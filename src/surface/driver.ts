/**
 * Opens a page in the machine's own Chrome as one identity and records what
 * that identity's browser held: the rendered page and every JSON response.
 *
 * A recorded page can then be loaded again from the recording, with chosen
 * values in the JSON changed. Replays answer the page's API calls from the
 * recording, so those never reach the server again and nothing is written.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import { interpolateEnv } from "../audit/http.ts";
import { type Browser, launchBrowser } from "../browser/chrome.ts";
import { ConfigError, parseJsonFile } from "../config.ts";
import { type CollectArgs, collectSurface, type CollectedSurface } from "./collect.ts";
import { inlineResponses, labelOf, parseJson } from "./record.ts";
import type { LoadedScript, RecordedResponse, SurfaceIdentityConfig, SurfaceSnapshot } from "./types.ts";

export interface CaptureRequest {
  baseUrl: string;
  url: string;
  identityName: string;
  identity: SurfaceIdentityConfig;
  waitFor?: string;
  absentSelectors: string[];
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
}

/** New JSON for a recorded response, or the response's own `json` to leave it alone. */
export type EditResponse = (response: RecordedResponse) => unknown;

export interface ReplayOptions {
  /**
   * Ask the server for the document again and replay only the data. Some
   * development servers tie a document to a live connection and it will not
   * start from a copy.
   */
  freshDocument?: boolean;
  /** Look this much later (ms) than usual, which shows what moves on its own. */
  linger?: number;
}

export interface SurfaceDriver {
  capture(request: CaptureRequest): Promise<SurfaceSnapshot>;
  /** Load the page again from `recorded`, with `edit` applied to its JSON. Absent in drivers that cannot. */
  replay?(request: CaptureRequest, recorded: SurfaceSnapshot, edit: EditResponse, options?: ReplayOptions): Promise<SurfaceSnapshot>;
  /** What the identity sees, and the same page with every blur lifted when there is one. JPEG, base64. */
  picture?(request: CaptureRequest, recorded: SurfaceSnapshot): Promise<{ seen: string; lifted?: string } | undefined>;
  close(): Promise<void>;
}

const COLLECT_LIMITS = { maxBlocks: 5000, maxText: 500 } as const;
const MAX_BODY = 5_000_000;
/** Kinds of request whose answer is data. The rest (scripts, styles, images) replays from the network. */
const DATA = new Set(["XHR", "Fetch"]);
/** Never awaited: they stay open for as long as the page does. */
const ENDLESS = new Set(["EventSource", "WebSocket", "Ping", "Preflight"]);
/** JSON for the browser, not for the page. */
const NOT_DATA = new Set(["Manifest", "Script", "Stylesheet", "Image"]);

interface Exchange {
  key: string;
  label: string;
  url: string;
  type: string;
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  /** Set when the body is JSON the rules look at. */
  response?: RecordedResponse;
}

function emptySnapshot(request: CaptureRequest, error: string): SurfaceSnapshot {
  return { identity: request.identityName, url: request.url, finalUrl: request.url, status: 0, blocks: [], attributes: [], scripts: [], storage: [], selectorMatches: [], error };
}

const keyOf = (method: string, url: string, postData: string | undefined): string => `${method} ${url} ${postData ?? ""}`;

interface StorageState {
  cookies: Array<Record<string, unknown>>;
  origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
}

async function readStorageState(file: string, env: NodeJS.ProcessEnv): Promise<StorageState> {
  const resolved = path.resolve(interpolateEnv(file, env));
  try {
    const state = parseJsonFile(await readFile(resolved, "utf8")) as Partial<StorageState>;
    return { cookies: state.cookies ?? [], origins: state.origins ?? [] };
  } catch (error) {
    throw new ConfigError(`cannot read storageState ${resolved}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Cookie fields Chrome accepts, from a storage-state file. */
function cookieParam(cookie: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of ["name", "value", "domain", "path", "secure", "httpOnly"]) if (cookie[name] !== undefined) out[name] = cookie[name];
  if (["Strict", "Lax", "None"].includes(String(cookie.sameSite))) out.sameSite = cookie.sameSite;
  if (typeof cookie.expires === "number" && cookie.expires > 0) out.expires = cookie.expires;
  return out;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The value of `promise`, or undefined once `ms` have passed. Leaves no timer behind. */
async function within<T>(ms: number, promise: Promise<T>): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise, new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** Bring a page to rest: reveal scroll-triggered sections, end running animations. Runs in the page. */
const SETTLE = `(async () => {
  const frame = () => new Promise((resolve) => { requestAnimationFrame(() => resolve()); setTimeout(resolve, 50); });
  const root = document.scrollingElement;
  if (root) {
    const end = Math.min(root.scrollHeight, 20000);
    for (let y = 0; y < end; y += Math.max(400, innerHeight)) { root.scrollTo(0, y); await frame(); }
    root.scrollTo(0, 0);
    await frame();
  }
  for (const animation of document.getAnimations()) {
    try { if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish(); } catch {}
  }
  await frame();
})()`;

/** Lift every blur, frosted panel and transparent text, and say whether there were any. Runs in the page. */
const LIFT = `(() => {
  let lifted = 0;
  const visit = (root) => {
    for (const element of root.querySelectorAll("*")) {
      const style = getComputedStyle(element);
      const set = (name, value) => { element.style.setProperty(name, value, "important"); lifted += 1; };
      if (/blur\\(/.test(style.filter)) set("filter", "none");
      if (/blur\\(/.test(style.backdropFilter || "") && (style.position === "absolute" || style.position === "fixed")) set("visibility", "hidden");
      if (style.color === "rgba(0, 0, 0, 0)" && element.childNodes.length > 0 && style.webkitBackgroundClip !== "text") { set("color", "#111"); set("text-shadow", "none"); }
      if (element.shadowRoot) visit(element.shadowRoot);
    }
  };
  visit(document);
  return lifted;
})()`;

type InPage = (tools: { send: <T = any>(method: string, params?: Record<string, unknown>) => Promise<T>; evaluate: <T>(expression: string) => Promise<T> }) => Promise<void>;

class ChromeDriver implements SurfaceDriver {
  #browsers = new Map<string, Promise<Browser>>();
  #recordings = new WeakMap<SurfaceSnapshot, Exchange[]>();
  #env: NodeJS.ProcessEnv;

  constructor(env: NodeJS.ProcessEnv) {
    this.#env = env;
  }

  /** One browser for every throwaway identity, and one per saved sign-in, which owns its profile directory. */
  #browser(profile: string | undefined): Promise<Browser> {
    const key = profile ?? "";
    let browser = this.#browsers.get(key);
    if (browser === undefined) {
      browser = launchBrowser({ env: this.#env, ...(profile === undefined ? {} : { profileDir: profile }) }).catch((error: unknown) => {
        if (profile === undefined) throw error;
        throw new Error(`could not open the saved sign-in ${profile}. Is its login window still open? Close it and try again.\n  ${error instanceof Error ? error.message : String(error)}`);
      });
      this.#browsers.set(key, browser);
    }
    return browser;
  }

  async start(): Promise<this> {
    await this.#browser(undefined);
    return this;
  }

  capture(request: CaptureRequest): Promise<SurfaceSnapshot> {
    return this.#load(request, undefined, undefined);
  }

  replay(request: CaptureRequest, recorded: SurfaceSnapshot, edit: EditResponse, options: ReplayOptions = {}): Promise<SurfaceSnapshot> {
    const recording = this.#recordings.get(recorded) ?? [];
    return this.#load(request, options.freshDocument === true ? recording.filter((exchange) => exchange.type !== "Document") : recording, edit, undefined, options.linger);
  }

  async picture(request: CaptureRequest, recorded: SurfaceSnapshot): Promise<{ seen: string; lifted?: string } | undefined> {
    let seen: string | undefined;
    let lifted: string | undefined;
    await this.#load(request, this.#recordings.get(recorded) ?? [], undefined, async ({ send, evaluate }) => {
      const height = Math.min(2400, Math.max(320, await evaluate<number>("Math.ceil(document.body ? document.body.getBoundingClientRect().bottom + 24 : 0)")));
      const shoot = async (): Promise<string> =>
        (await send("Page.captureScreenshot", { format: "jpeg", quality: 70, captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1280, height, scale: 0.75 } })).data as string;
      seen = await shoot();
      if ((await evaluate<number>(LIFT)) > 0) lifted = await shoot();
    });
    return seen === undefined ? undefined : { seen, ...(lifted === undefined ? {} : { lifted }) };
  }

  async #load(request: CaptureRequest, recording: Exchange[] | undefined, edit: EditResponse | undefined, afterwards?: InPage, linger = 0): Promise<SurfaceSnapshot> {
    const env = request.env ?? this.#env;
    const origin = new URL(request.baseUrl).origin;
    const { identity } = request;
    const headers = Object.entries(identity.headers ?? {}).map(([name, value]) => ({ name, value: interpolateEnv(value, env) }));
    const cookies = Object.entries(identity.cookies ?? {}).map(([name, value]) => ({ name, value: interpolateEnv(value, env), url: origin }));
    const state = identity.storageState === undefined ? undefined : await readStorageState(identity.storageState, env);
    const profile = identity.profile === undefined ? undefined : path.resolve(interpolateEnv(identity.profile, env));

    const { cdp } = await this.#browser(profile);
    // A saved sign-in lives in the profile's own context; everyone else gets a fresh one.
    const context: string | undefined = profile === undefined ? (await cdp.send("Target.createBrowserContext", { disposeOnDetach: true })).browserContextId : undefined;
    const inContext = context === undefined ? {} : { browserContextId: context };
    const unsubscribe: Array<() => void> = [];
    let targetId: string | undefined;
    try {
      const allCookies = [...(state?.cookies ?? []).map(cookieParam), ...cookies];
      if (allCookies.length > 0) await cdp.send("Storage.setCookies", { cookies: allCookies, ...inContext });
      await cdp.send("Browser.setDownloadBehavior", { behavior: "deny", ...inContext }).catch(() => undefined);

      targetId = (await cdp.send("Target.createTarget", { url: "about:blank", ...inContext })).targetId as string;
      const session = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })).sessionId as string;
      const send = <T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> => cdp.send<T>(method, params, session);
      const on = (method: string, handler: (params: any) => void): void => {
        unsubscribe.push(cdp.on(method, (params, from) => (from === session ? handler(params) : undefined)));
      };

      // --- what came over the network -------------------------------------
      const exchanges: Exchange[] = [];
      const bodies: Array<Promise<void>> = [];
      const inflight = new Map<string, number>();
      const seen = new Map<string, { method: string; url: string; postData?: string; type: string; response?: any }>();
      let lastActivity = Date.now();
      let mainStatus = 0;
      let mainFrame = "";
      const mimeOf = (response: any): string => String(response?.mimeType ?? "").toLowerCase();

      on("Network.requestWillBeSent", (event) => {
        lastActivity = Date.now();
        if (event.redirectResponse !== undefined) inflight.delete(event.requestId);
        seen.set(event.requestId, { method: event.request.method, url: event.request.url, type: event.type ?? "Other", ...(event.request.postData === undefined ? {} : { postData: event.request.postData }) });
        if (!ENDLESS.has(event.type) && /^https?:/.test(event.request.url)) inflight.set(event.requestId, Date.now());
      });
      on("Network.responseReceived", (event) => {
        const entry = seen.get(event.requestId);
        if (entry === undefined) return;
        entry.response = event.response;
        entry.type = event.type;
        if (event.type === "Document" && event.frameId === mainFrame) mainStatus = event.response.status;
        // A stream that never ends must not hold the page open.
        if (ENDLESS.has(event.type) || mimeOf(event.response) === "text/event-stream") inflight.delete(event.requestId);
      });
      const ended = (event: any, failed: boolean): void => {
        lastActivity = Date.now();
        inflight.delete(event.requestId);
        const entry = seen.get(event.requestId);
        if (failed || entry?.response === undefined || recording !== undefined) return;
        const mime = mimeOf(entry.response);
        const isData = DATA.has(entry.type) || (/[/+]json\b/.test(mime) && !NOT_DATA.has(entry.type) && !/\/favicon\.ico$|manifest/.test(entry.url));
        const sameOrigin = new URL(entry.url).origin === origin;
        const isScript = entry.type === "Script" && sameOrigin;
        const isDocument = entry.type === "Document" && sameOrigin;
        if (!isData && !isScript && !isDocument) return;
        bodies.push(
          send("Network.getResponseBody", { requestId: event.requestId })
            .then((result: { body: string; base64Encoded: boolean }) => {
              const body = Buffer.from(result.body, result.base64Encoded ? "base64" : "utf8");
              if (body.length > MAX_BODY) return;
              const label = labelOf(entry.method, entry.url, entry.postData);
              const exchange: Exchange = { key: keyOf(entry.method, entry.url, entry.postData), label, url: entry.url, type: entry.type, status: entry.response.status, headers: entry.response.headers, body };
              if (isData) {
                const parsed = parseJson(body.toString("utf8"));
                if (parsed.ok) exchange.response = { label, ...(sameOrigin ? {} : { origin: new URL(entry.url).origin }), via: "http", status: exchange.status, json: parsed.value };
              }
              exchanges.push(exchange);
            })
            .catch(() => undefined),
        );
      };
      on("Network.loadingFinished", (event) => ended(event, false));
      on("Network.loadingFailed", (event) => ended(event, true));

      // --- what the browser is allowed to send ------------------------------
      const queues = new Map<string, Exchange[]>();
      const byLabel = new Map<string, Exchange[]>();
      for (const exchange of recording ?? []) {
        for (const [map, key] of [[queues, exchange.key], [byLabel, exchange.label]] as const) map.set(key, [...(map.get(key) ?? []), exchange]);
      }
      /** Recorded answer to a request: the same call, else the same endpoint. The last answer repeats. */
      const recorded = (method: string, url: string, postData: string | undefined, isData: boolean): Exchange | undefined => {
        const queue = queues.get(keyOf(method, url, postData)) ?? (isData ? byLabel.get(labelOf(method, url, postData)) : undefined);
        return queue === undefined ? undefined : queue.length > 1 ? queue.shift() : queue[0];
      };
      on("Fetch.requestPaused", (event) => {
        const { requestId, request: outgoing, resourceType } = event as { requestId: string; request: { method: string; url: string; headers: Record<string, string>; postData?: string }; resourceType: string };
        const answer = (method: string, params: Record<string, unknown> = {}): void => void send(method, { requestId, ...params }).catch(() => undefined);
        if (recording !== undefined) {
          const isData = DATA.has(resourceType);
          const match = recorded(outgoing.method, outgoing.url, outgoing.postData, isData);
          if (match !== undefined) {
            const changed = match.response === undefined || edit === undefined ? undefined : edit(match.response);
            const body = changed === undefined || changed === match.response!.json ? match.body : Buffer.from(JSON.stringify(changed));
            const kept = Object.entries(match.headers).filter(([name]) => !/^(?:content-(?:encoding|length)|transfer-encoding|set-cookie|:.*)$/i.test(name));
            answer("Fetch.fulfillRequest", {
              responseCode: match.status,
              responseHeaders: kept.flatMap(([name, value]) => value.split("\n").map((line) => ({ name, value: line }))),
              body: body.toString("base64"),
            });
            return;
          }
          if (outgoing.method === "OPTIONS") {
            answer("Fetch.fulfillRequest", {
              responseCode: 204,
              responseHeaders: [
                { name: "Access-Control-Allow-Origin", value: outgoing.headers.Origin ?? origin },
                { name: "Access-Control-Allow-Credentials", value: "true" },
                { name: "Access-Control-Allow-Methods", value: outgoing.headers["Access-Control-Request-Method"] ?? "GET" },
                { name: "Access-Control-Allow-Headers", value: outgoing.headers["Access-Control-Request-Headers"] ?? "content-type" },
              ],
            });
            return;
          }
          // Not in the recording: only the page's own code may still come from the server.
          if (outgoing.method !== "GET" || !["Script", "Stylesheet", "Font", "Document"].includes(resourceType)) {
            answer("Fetch.failRequest", { errorReason: "BlockedByClient" });
            return;
          }
        }
        // Credentials go to the audited origin and nowhere else.
        if (headers.length > 0 && new URL(outgoing.url).origin === origin) {
          const names = new Set(headers.map((header) => header.name.toLowerCase()));
          const original = Object.entries(outgoing.headers).filter(([name]) => !names.has(name.toLowerCase()));
          answer("Fetch.continueRequest", { headers: [...original.map(([name, value]) => ({ name, value })), ...headers] });
        } else answer("Fetch.continueRequest");
      });
      on("Page.javascriptDialogOpening", () => void send("Page.handleJavaScriptDialog", { accept: false }).catch(() => undefined));
      let loaded: () => void = () => undefined;
      const load = new Promise<void>((resolve) => (loaded = resolve));
      on("Page.loadEventFired", () => loaded());

      await Promise.all([
        send("Page.enable"),
        send("Runtime.enable"),
        send("Network.enable", { maxTotalBufferSize: 100_000_000, maxResourceBufferSize: 20_000_000, maxPostDataSize: 200_000 }),
        send("Network.setBypassServiceWorker", { bypass: true }),
        send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }),
        send("Emulation.setFocusEmulationEnabled", { enabled: true }),
        send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }),
        ...(recording !== undefined || headers.length > 0 ? [send("Fetch.enable", { patterns: [{ urlPattern: "http*", requestStage: "Request" }] })] : []),
        ...(state?.origins ?? []).map((entry) =>
          send("Page.addScriptToEvaluateOnNewDocument", {
            source: `if (location.origin === ${JSON.stringify(entry.origin)}) for (const { name, value } of ${JSON.stringify(entry.localStorage)}) try { localStorage.setItem(name, value); } catch {}`,
          }),
        ),
      ]);
      mainFrame = (await send("Page.getFrameTree")).frameTree.frame.id;

      // --- load and settle ---------------------------------------------------
      const deadline = Date.now() + request.timeoutMs;
      const quiet = async (ms: number): Promise<void> => {
        while (Date.now() < deadline) {
          const now = Date.now();
          // A request that has been out for long is polling or stuck; stop waiting for it.
          const busy = [...inflight.values()].some((startedAt) => now - startedAt < 8000);
          if (!busy && now - lastActivity >= ms) return;
          await delay(25);
        }
      };
      const navigated = await send<{ errorText?: string }>("Page.navigate", { url: request.url });
      if (navigated.errorText !== undefined) {
        const refused = /CONNECTION_REFUSED/.test(navigated.errorText);
        return emptySnapshot(request, refused ? `nothing is listening on ${origin}` : navigated.errorText);
      }
      const onTime = await within(request.timeoutMs, load.then(() => true));
      if (onTime !== true && mainStatus === 0) return emptySnapshot(request, `did not load within ${request.timeoutMs / 1000} s`);
      const still = recording === undefined ? 400 : 150;
      await quiet(still);

      const evaluate = async <T>(expression: string): Promise<T> => {
        const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
        if (result.exceptionDetails !== undefined) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
        return result.result.value as T;
      };
      if (request.waitFor !== undefined) {
        const present = `document.querySelector(${JSON.stringify(request.waitFor)}) !== null`;
        while (!(await evaluate<boolean>(present))) {
          if (Date.now() > deadline) return { ...emptySnapshot(request, `waitFor selector "${request.waitFor}" never appeared`), status: mainStatus };
          await delay(50);
        }
        await quiet(still);
      }
      // Navigation inside the page (a redirect to a sign-in page, say) destroys the script context: start over.
      let collected: CollectedSurface | undefined;
      for (let attempt = 0; collected === undefined; attempt += 1) {
        try {
          await evaluate(SETTLE);
          await quiet(still);
          if (linger > 0) await delay(linger);
          const args: CollectArgs = { absentSelectors: request.absentSelectors, ...COLLECT_LIMITS };
          collected = await evaluate<CollectedSurface>(`(${collectSurface.toString()})(${JSON.stringify(args)})`);
        } catch (error) {
          if (attempt >= 3) throw error;
          await delay(200);
          await quiet(still);
        }
      }
      await afterwards?.({ send, evaluate });
      const finalUrl = await evaluate<string>("location.href");
      await within(5000, Promise.all(bodies));

      const loadedScripts: LoadedScript[] = [];
      const http: RecordedResponse[] = [];
      for (const exchange of exchanges) {
        if (exchange.response !== undefined) http.push(exchange.response);
        else if (exchange.type === "Script") loadedScripts.push({ path: new URL(exchange.url).pathname, text: exchange.body.toString("utf8") });
      }
      const snapshot: SurfaceSnapshot = {
        identity: request.identityName,
        url: request.url,
        finalUrl,
        status: mainStatus,
        ...collected,
        responses: [...http, ...inlineResponses(collected.scripts)],
        loadedScripts,
      };
      // Scripts replay from the server's cache headers; keep only documents and data.
      if (recording === undefined) this.#recordings.set(snapshot, exchanges.filter((exchange) => exchange.type !== "Script"));
      return snapshot;
    } finally {
      for (const stop of unsubscribe) stop();
      if (context !== undefined) await cdp.send("Target.disposeBrowserContext", { browserContextId: context }).catch(() => undefined);
      else if (targetId !== undefined) await cdp.send("Target.closeTarget", { targetId }).catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    await Promise.all([...this.#browsers.values()].map((browser) => browser.then((open) => open.close()).catch(() => undefined)));
  }
}

/** Start Chrome, or fail with a message that says how to get it. */
export function launchDriver(env: NodeJS.ProcessEnv = process.env): Promise<SurfaceDriver> {
  return new ChromeDriver(env).start();
}
