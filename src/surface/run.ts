import { sensitiveField } from "../audit/rules.ts";
import type { EndpointObservation } from "../audit/types.ts";
import { type Finding, type ScanSummary, VERSION } from "../index.ts";
import { sortFindings } from "../scan/artifact.ts";
import { type CaptureRequest, launchDriver, type SurfaceDriver } from "./driver.ts";
import { normalizePath } from "./record.ts";
import { SURFACE_RULES } from "./rules.ts";
import { tracePage } from "./trace.ts";
import { distinctive, PageText } from "./values.ts";
import type { FieldRef, PageConfig, PageObservation, SurfaceConfig, SurfaceSnapshot } from "./types.ts";

/** What was seen on one page, for reports that say what was checked and not only what was wrong. */
export interface PageSummary {
  path: string;
  /** Identities whose page was evaluated. */
  evaluated: string[];
  /** Identities sent to another page, and where. */
  redirected: Record<string, string>;
  /** Identities whose page could not be read, and why. */
  failed: Record<string, string>;
  /** JSON responses read across identities. */
  responses: number;
  /** Fields the top tier sees that a lower tier was not sent: the boundary working. */
  withheld: Record<string, FieldRef[]>;
  /** Blurred texts that turned out to be stand-ins. */
  standIns: number;
}

export interface PagePicture {
  page: string;
  identity: string;
  /** JPEG, base64. */
  seen: string;
  lifted?: string;
}

export interface SurfaceResult extends ScanSummary {
  layer: "surface";
  target: string;
  identities: string[];
  pagesAudited: number;
  /** Page loads that rendered and were evaluated by the rules. */
  snapshotsEvaluated: number;
  /** Page loads replayed from the recording, with values changed, to settle what each value does. */
  replays: number;
  pages: PageSummary[];
  /** Identities that saw exactly what the top one saw on every page: often a sign-in that did not hold. */
  sameAsTop: string[];
  /** Asked for with `pictures`: pages with a finding, as the identity sees them and with the blur lifted. */
  pictures?: PagePicture[];
  ignored: number;
  warnings: string[];
}

export interface SurfaceOptions {
  env?: NodeJS.ProcessEnv;
  /** Injected in tests; defaults to the machine's Chrome. */
  driver?: SurfaceDriver;
  /** Follow same-origin links from the configured pages, up to this many pages in all. */
  maxPages?: number;
  onPage?: (path: string, index: number) => void;
  /** Photograph pages that have a finding. */
  pictures?: boolean;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MIN_TEXT = 12;

/** Links that act instead of showing something, and links to files. */
const NOT_A_PAGE =
  /(?:^|[/_-])(?:log-?out|sign-?out|signoff|delete|remove|destroy|unsubscribe|cancel|reset|revoke|disconnect|deactivate|impersonate|export|download|callback|api)(?:[/_?-]|$)|\.(?:pdf|zip|csv|xlsx?|docx?|pptx?|json|xml|txt|ics|png|jpe?g|gif|svg|webp|mp[34]|dmg|exe|apk)(?:\?|$)/i;

function errorOf(snapshot: SurfaceSnapshot): string | undefined {
  if (snapshot.error !== undefined) return snapshot.error;
  return snapshot.status >= 400 ? `HTTP ${snapshot.status}` : undefined;
}

/** Text from the app ends up in terminals and logs: drop control and direction-changing characters. */
function printable<T>(value: T): T {
  if (typeof value === "string") return value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "") as T;
  if (Array.isArray(value)) return value.map(printable) as T;
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, printable(inner)])) as T;
  return value;
}

/** Credentials and hashes in what the page received, whoever asked. */
function sensitiveFields(tiers: string[], snapshots: ReadonlyMap<string, SurfaceSnapshot>, seen: Set<string>): Finding[] {
  const byLabel = new Map<string, EndpointObservation>();
  for (const [identity, snapshot] of snapshots) {
    for (const response of snapshot.responses ?? []) {
      const observation = byLabel.get(response.label) ?? { endpoint: { method: "GET", path: "/" }, label: response.label, tiers, responses: new Map() };
      if (!observation.responses.has(identity)) observation.responses.set(identity, { identity, status: response.status, contentType: "application/json", json: response.json, isJson: true });
      byLabel.set(response.label, observation);
    }
  }
  return [...byLabel.values()].flatMap((observation) =>
    sensitiveField.check(observation).filter((finding) => {
      const first = finding.evidence[0];
      const key = first?.kind === "response" ? `${first.endpoint} ${first.jsonPath}` : finding.message;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  );
}

/**
 * Layer 3: open each page as each identity, one page at a time, trace what each value the page received does there, and run the
 * surface rules over what each identity's browser held.
 */
export async function runSurface(config: SurfaceConfig, options: SurfaceOptions = {}): Promise<SurfaceResult> {
  const startedAt = new Date().toISOString();
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const minTextLength = config.minTextLength ?? DEFAULT_MIN_TEXT;
  const origin = new URL(config.baseUrl).origin;
  const findings: Finding[] = [];
  const warnings: string[] = [];
  const pages: PageSummary[] = [];
  const pictures: PagePicture[] = [];
  let snapshotsEvaluated = 0;
  let replays = 0;

  const queue: PageConfig[] = [...config.pages];
  const known = new Set(config.pages.map((page) => normalizePath(new URL(page.path, config.baseUrl).pathname)));
  const maxPages = Math.max(options.maxPages ?? 0, config.pages.length);
  const sensitive = new Set<string>();
  const reported = new Set<string>();
  const observations: Array<{ observation: PageObservation; requests: Map<string, CaptureRequest> }> = [];
  /** Everything each identity saw, on any page. */
  const seenAnywhere = new Map<string, PageText[]>();

  const driver = options.driver ?? (await launchDriver(options.env));
  try {
    for (let index = 0; index < queue.length && index < maxPages; index += 1) {
      const page = queue[index]!;
      options.onPage?.(page.path, index);
      const url = new URL(page.path, config.baseUrl).toString();
      const observation: PageObservation = { page, url, tiers: config.tiers, snapshots: new Map(), minTextLength };
      const requests = new Map<string, CaptureRequest>();
      const summary: PageSummary = { path: printable(page.path), evaluated: [], redirected: {}, failed: {}, responses: 0, withheld: {}, standIns: 0 };
      pages.push(summary);

      // Every identity loads the page at the same time, each in a browser context of its own.
      const captures: Array<{ identityName: string; request: CaptureRequest; snapshot: Promise<SurfaceSnapshot> }> = [];
      for (const identityName of config.tiers) {
        const identity = config.identities[identityName];
        if (identity === undefined) {
          warnings.push(`${page.path}: identity "${identityName}" is not defined`);
          continue;
        }
        const request: CaptureRequest = {
          baseUrl: config.baseUrl,
          url,
          identityName,
          identity,
          absentSelectors: page.expect?.[identityName]?.absentSelectors ?? [],
          timeoutMs,
          ...(page.waitFor === undefined ? {} : { waitFor: page.waitFor }),
          ...(options.env === undefined ? {} : { env: options.env }),
        };
        captures.push({ identityName, request, snapshot: driver.capture(request) });
      }
      await Promise.all(captures.map((capture) => capture.snapshot));
      for (const { identityName, request, snapshot: pending } of captures) {
        const snapshot = await pending;
        if (snapshot.error === undefined && new URL(snapshot.finalUrl).origin !== origin) {
          snapshot.error = `redirected off the audited origin to ${new URL(snapshot.finalUrl).origin}`;
        }
        observation.snapshots.set(identityName, snapshot);
        requests.set(identityName, request);

        for (const match of snapshot.selectorMatches) {
          if (match.text === "(invalid selector)") warnings.push(`${page.path}: absentSelectors entry "${match.selector}" is not a valid CSS selector`);
        }
        const error = errorOf(snapshot);
        if (error !== undefined) {
          summary.failed[identityName] = error;
          warnings.push(`${page.path} as ${identityName}: ${error}, not evaluated`);
          continue;
        }
        snapshotsEvaluated += 1;
        summary.evaluated.push(identityName);
        summary.responses += snapshot.responses?.length ?? 0;
        if (new URL(snapshot.finalUrl).pathname !== new URL(url).pathname) {
          summary.redirected[identityName] = new URL(snapshot.finalUrl).pathname;
          warnings.push(`${page.path} as ${identityName}: landed on ${snapshot.finalUrl}`);
        }
        for (const link of snapshot.links ?? []) {
          const path = normalizePath(new URL(link, config.baseUrl).pathname);
          if (options.maxPages === undefined || known.has(path) || NOT_A_PAGE.test(link)) continue;
          known.add(path);
          queue.push({ path: link });
        }
      }

      const traced = await tracePage(driver, config.tiers, observation.snapshots, requests);
      observation.flows = traced.flows;
      replays += traced.replays;
      for (const [identity, flow] of traced.flows) {
        if (flow.withheld.length > 0) summary.withheld[identity] = printable(flow.withheld.map(({ raw: _raw, ...field }) => field));
        summary.standIns += flow.veiled.filter((text) => text.origin === "code").length;
      }
      for (const [identity, snapshot] of observation.snapshots) {
        if (errorOf(snapshot) === undefined) seenAnywhere.set(identity, [...(seenAnywhere.get(identity) ?? []), PageText.visible(snapshot)]);
      }
      observations.push({ observation, requests });
    }

    for (const { observation, requests } of observations) {
      const { page } = observation;
      for (const [identity, flow] of observation.flows ?? []) {
        // Shown to this identity on another page: open to it, only not here.
        const texts = seenAnywhere.get(identity) ?? [];
        flow.unseen = flow.unseen.filter((field) => field.items !== undefined || field.raw === undefined || !distinctive(field.raw.kind, field.raw.value) || !texts.some((text) => text.shows(field.raw!.kind, field.raw!.value)));
      }
      const usable = new Map([...observation.snapshots].filter(([, snapshot]) => errorOf(snapshot) === undefined));
      const found = [...SURFACE_RULES.flatMap((rule) => rule.check(observation)), ...sensitiveFields(config.tiers, usable, sensitive)];
      for (const finding of found) {
        // A layout repeats on every page; its findings are worth saying once.
        const key = JSON.stringify([finding.ruleId, finding.evidence.map((item) => (item.kind === "response" ? [item.endpoint, item.identity, item.jsonPath] : item.excerpt))]);
        if (reported.has(key)) continue;
        reported.add(key);
        findings.push(printable({ ...finding, page: page.path }));
      }
      if (options.pictures === true && driver.picture !== undefined) {
        const concerned = new Set(findings.filter((finding) => finding.page === printable(page.path)).flatMap((finding) => finding.evidence.flatMap((item) => (item.kind === "file" || item.identity === undefined ? [] : [item.identity]))));
        for (const identity of concerned) {
          const picture = await driver.picture(requests.get(identity)!, observation.snapshots.get(identity)!).catch(() => undefined);
          if (picture !== undefined) pictures.push({ page: page.path, identity, ...picture });
        }
      }
    }
  } finally {
    if (options.driver === undefined) await driver.close();
  }

  const top = config.tiers[config.tiers.length - 1]!;
  const comparable = observations.map(({ observation }) => observation.snapshots).filter((snapshots) => [...snapshots.values()].every((snapshot) => errorOf(snapshot) === undefined));
  const lookOf = (snapshot: SurfaceSnapshot | undefined): string => (snapshot === undefined ? "" : `${new URL(snapshot.finalUrl).pathname}\n${PageText.visible(snapshot).text}`);
  const sameAsTop = comparable.length === 0 ? [] : config.tiers.slice(0, -1).filter((tier) => comparable.every((snapshots) => lookOf(snapshots.get(tier)) === lookOf(snapshots.get(top))));

  return {
    version: VERSION,
    layer: "surface",
    target: config.baseUrl,
    identities: [...config.tiers],
    pagesAudited: pages.length,
    snapshotsEvaluated,
    replays,
    pages,
    sameAsTop,
    ...(options.pictures === true ? { pictures } : {}),
    ignored: 0,
    warnings,
    startedAt,
    finishedAt: new Date().toISOString(),
    findings: sortFindings(findings),
  };
}
