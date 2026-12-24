/**
 * Surface rules. Each inspects one page observed as every identity.
 *
 * - surface/expected-absent-present: the operator said identity X must not
 *   receive text T (or selector S) on this page, and it is somewhere in X's
 *   DOM, attributes, inline scripts or storage. High/high: the operator's
 *   own contract.
 * - surface/higher-tier-data-in-response: a JSON value the top tier's page
 *   shows arrived for a lower tier, whose page does not show it. High
 *   confidence when an experiment settled it (changing the value changes
 *   the top tier's page and not this one's), medium when only read.
 * - surface/hidden-higher-tier-content: text the top tier can see is present
 *   for a lower tier but hidden from it (display:none, blur, clipped, in an
 *   attribute, inline script or storage). The paywall is cosmetic.
 *   High/high: the same text, visible to one tier and hidden in another's
 *   page, is not a coincidence.
 * - surface/obscured-content: a lower tier's page blurs or makes transparent
 *   real-looking text. Blur is how UIs fake a paywall; legitimate hidden UI
 *   (menus, tabs) uses display or visibility instead. High confidence when
 *   the text follows a value from a response; not reported when it is
 *   written in the page's own scripts and no data moves it, which is what a
 *   stand-in behind a blur looks like.
 * - surface/higher-tier-content-in-script: long text only the top tier sees
 *   is in a script the lower tier downloads. Medium/low: interface wording
 *   lives there too.
 * - surface/unexplained-data: with nobody more privileged to compare to, a
 *   page that asks for an upgrade received values it does nothing with.
 *   Medium/low: a prompt to look, not a verdict.
 *
 * Tabs, menus and dialogs hidden for every tier never fire the differential
 * rules, because those require the top tier to see the content.
 */
import type { Confidence, Evidence, Finding, Severity } from "../index.ts";
import { isDataScript } from "./record.ts";
import { codeOf, inCode } from "./trace.ts";
import type { HiddenBy, PageObservation, SurfaceSnapshot, UnseenField } from "./types.ts";
import { distinctive, PLACEHOLDER, UPSELL } from "./values.ts";

export interface SurfaceRule {
  id: string;
  defaultSeverity: Severity;
  defaultConfidence: Confidence;
  check(observation: PageObservation): Finding[];
}

const RULES_DOC = "https://github.com/inviy/evershield/blob/main/docs/rules.md";
const help = (id: string) => `${RULES_DOC}#${id.replace("/", "")}`;

function excerpt(text: string, max = 80): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function usable(snapshot: SurfaceSnapshot | undefined): snapshot is SurfaceSnapshot {
  return snapshot !== undefined && snapshot.error === undefined && snapshot.status < 400;
}

interface Hit {
  selector: string;
  where: string;
  text: string;
}

/** Find `needle` in everything the identity received, hidden or not. */
function locate(snapshot: SurfaceSnapshot, needle: string, options: { hiddenOnly: boolean; code: boolean }): Hit | undefined {
  for (const block of snapshot.blocks) {
    if (options.hiddenOnly && block.hiddenBy === null) continue;
    if (block.text.includes(needle)) {
      return { selector: block.selector, where: block.hiddenBy === null ? "visible text" : `text hidden by ${block.hiddenBy}`, text: block.text };
    }
  }
  for (const attribute of snapshot.attributes) {
    if (attribute.value.includes(needle)) return { selector: `${attribute.selector}[${attribute.name}]`, where: `attribute ${attribute.name}`, text: attribute.value };
  }
  for (const script of snapshot.scripts) {
    if (!options.code && !isDataScript(script.text)) continue;
    if (inCode(script.text, needle)) return { selector: script.selector, where: "inline script", text: needle };
  }
  for (const entry of snapshot.storage) {
    if (entry.value.includes(needle) || entry.key.includes(needle)) {
      return { selector: `${entry.area}[${JSON.stringify(entry.key)}]`, where: entry.area, text: needle };
    }
  }
  return undefined;
}

export const expectedAbsentPresent: SurfaceRule = {
  id: "surface/expected-absent-present",
  defaultSeverity: "high",
  defaultConfidence: "high",
  check(observation) {
    const findings: Finding[] = [];
    for (const [identity, expectation] of Object.entries(observation.page.expect ?? {})) {
      const snapshot = observation.snapshots.get(identity);
      if (!usable(snapshot)) continue;
      for (const text of expectation.absentText ?? []) {
        const hit = locate(snapshot, text, { hiddenOnly: false, code: true });
        if (hit === undefined) continue;
        findings.push({
          ruleId: expectedAbsentPresent.id,
          layer: "surface",
          severity: "high",
          confidence: "high",
          message: `${observation.page.path} gives ${identity} "${excerpt(text, 40)}" (${hit.where}), which the config says it must not receive`,
          evidence: [{ kind: "dom", url: observation.url, selector: hit.selector, identity, excerpt: excerpt(hit.text) }],
          remediation: "Do not send this content to this tier at all: render it on the server only for entitled users. Hiding it in the page is not a boundary.",
          helpUri: help(expectedAbsentPresent.id),
        });
      }
      for (const match of snapshot.selectorMatches) {
        if (match.text === "(invalid selector)") continue;
        findings.push({
          ruleId: expectedAbsentPresent.id,
          layer: "surface",
          severity: "high",
          confidence: "high",
          message: `${observation.page.path} renders "${match.selector}" for ${identity}, which the config says must match nothing`,
          evidence: [{ kind: "dom", url: observation.url, selector: match.selector, identity, excerpt: excerpt(match.text) }],
          remediation: "Do not render this element for this tier; if it needs a placeholder, render placeholder content, not the real value.",
          helpUri: help(expectedAbsentPresent.id),
        });
      }
    }
    return findings;
  },
};

export const hiddenHigherTierContent: SurfaceRule = {
  id: "surface/hidden-higher-tier-content",
  defaultSeverity: "high",
  defaultConfidence: "high",
  check(observation) {
    const findings: Finding[] = [];
    const topName = observation.tiers[observation.tiers.length - 1];
    const top = topName === undefined ? undefined : observation.snapshots.get(topName);
    if (!usable(top) || observation.tiers.length < 2) return findings;

    const seenByTop = top.blocks.filter((block) => block.hiddenBy === null);
    const topVisible = [...new Set(seenByTop.filter((block) => block.text.length >= observation.minTextLength).map((block) => block.text))];
    // Short values count when they are telling, such as "0.8237", and stand alone in the hidden element.
    const topShort = new Set(seenByTop.filter((block) => block.text.length < observation.minTextLength && /^[^\d]*\d[\d.,]*[^\d]*$/.test(block.text) && distinctive("number", (block.text.match(/[\d.,]*\d/) ?? ["0"])[0])).map((block) => block.text));
    // Two accounts hold different numbers. The same sentence in the same place, digits aside, is the same content.
    const shapeOf = (text: string): string => text.replace(/\d[\d.,]*/g, "#");
    const topShapes = new Set(seenByTop.filter((block) => /\d/.test(block.text) && /\p{L}{2}/u.test(block.text)).map((block) => `${block.selector}\n${shapeOf(block.text)}`));

    for (const identity of observation.tiers.slice(0, -1)) {
      const snapshot = observation.snapshots.get(identity);
      if (!usable(snapshot)) continue;
      const visibleHere = snapshot.blocks.filter((block) => block.hiddenBy === null).map((block) => block.text);
      // Already reported with the response it came from.
      const traced = new Set(observation.flows?.get(identity)?.unseen.flatMap((field) => (field.hidden === undefined ? [] : [field.hidden.selector])));
      const moving = observation.flows?.get(identity)?.moving;
      let reported = 0;
      for (const text of topVisible) {
        // Visible to this tier too: shared content, not a leak.
        if (visibleHere.some((visible) => visible.includes(text))) continue;
        const hit = locate(snapshot, text, { hiddenOnly: true, code: false });
        if (hit === undefined || traced.has(hit.selector) || moving?.selectors.has(hit.selector) === true || moving?.texts.has(text) === true) continue;
        reported += 1;
        if (reported > 20) break;
        findings.push({
          ruleId: hiddenHigherTierContent.id,
          layer: "surface",
          severity: "high",
          confidence: "high",
          message: `${observation.page.path}: "${excerpt(text, 40)}" is visible to ${topName} and present but hidden for ${identity} (${hit.where})`,
          evidence: [{ kind: "dom", url: observation.url, selector: hit.selector, identity, excerpt: excerpt(text) }],
          remediation: `Anyone on the ${identity} tier can read this in DevTools. Leave it out of the ${identity} page (server-render a placeholder) instead of hiding it.`,
          helpUri: help(hiddenHigherTierContent.id),
        });
      }
      const said = new Set(findings.flatMap((finding) => finding.evidence.flatMap((item) => (item.kind === "dom" ? [item.selector] : []))));
      for (const block of snapshot.blocks) {
        if (block.hiddenBy === null || moving?.selectors.has(block.selector) === true || moving?.texts.has(block.text) === true || traced.has(block.selector) || said.has(block.selector) || PLACEHOLDER.test(block.text)) continue;
        // On this tier's page as well, or out of sight for the top tier too: a marquee's second copy, a closed tab.
        if (visibleHere.includes(block.text) || top.blocks.some((other) => other.hiddenBy !== null && other.selector === block.selector)) continue;
        const exact = topShort.has(block.text);
        if (!exact && !topShapes.has(`${block.selector}\n${shapeOf(block.text)}`)) continue;
        reported += 1;
        if (reported > 20) break;
        findings.push({
          ruleId: hiddenHigherTierContent.id,
          layer: "surface",
          severity: "high",
          confidence: "medium",
          message: `${observation.page.path}: "${excerpt(block.text, 40)}" is hidden for ${identity} where ${topName} sees ${exact ? "it" : "the same line with their own numbers"} (text hidden by ${block.hiddenBy})`,
          evidence: [{ kind: "dom", url: observation.url, selector: block.selector, identity, excerpt: excerpt(block.text) }],
          remediation: `Anyone on the ${identity} tier can read this in DevTools. Leave it out of the ${identity} page (server-render a placeholder) instead of hiding it.`,
          helpUri: help(hiddenHigherTierContent.id),
        });
      }
    }
    return findings;
  },
};

const VEILS = new Set<HiddenBy>(["blur", "backdrop-blur", "transparent-text"]);

export const obscuredContent: SurfaceRule = {
  id: "surface/obscured-content",
  defaultSeverity: "high",
  defaultConfidence: "medium",
  check(observation) {
    const findings: Finding[] = [];
    // With one identity there is nothing more privileged to protect; still
    // check it, since blur on any audited page is the classic fake paywall.
    const lower = observation.tiers.length > 1 ? observation.tiers.slice(0, -1) : observation.tiers;
    for (const identity of lower) {
      const snapshot = observation.snapshots.get(identity);
      if (!usable(snapshot)) continue;
      const flow = observation.flows?.get(identity);
      // Veiled for the top tier as well: a notice over the page, or a "hide my balance" switch. Not a paywall.
      const top = observation.snapshots.get(observation.tiers[observation.tiers.length - 1]!);
      const everyone = new Set(top === snapshot ? [] : top?.blocks.filter((block) => block.hiddenBy !== null && VEILS.has(block.hiddenBy)).map((block) => block.selector));
      const asks = snapshot.blocks.some((block) => block.hiddenBy !== "display" && UPSELL.test(block.text));
      const origins = new Map(flow?.veiled.map((text) => [text.selector, text]));
      const traced = new Set(flow?.unseen.flatMap((field) => (field.hidden === undefined ? [] : [field.hidden.selector])));
      const obscured = snapshot.blocks.filter(
        (block) => block.hiddenBy !== null && VEILS.has(block.hiddenBy) && !everyone.has(block.selector) && flow?.moving.selectors.has(block.selector) !== true && (block.hiddenBy !== "backdrop-blur" || asks) && block.text.length >= (origins.get(block.selector)?.origin === "response" ? 1 : 3) && !PLACEHOLDER.test(block.text),
      );
      const real = obscured.filter((block) => origins.get(block.selector)?.origin === "response");
      // Text the page's own code spells out, which no data changes, is a stand-in.
      const suspect = obscured.filter((block) => !["code", "response"].includes(origins.get(block.selector)?.origin ?? "unknown"));
      const reported = real.length > 0 ? real : suspect;
      if (reported.every((block) => traced.has(block.selector))) continue;
      const evidence: Evidence[] = [];
      for (const block of reported.slice(0, 10)) {
        const field = origins.get(block.selector)?.field;
        if (field !== undefined) evidence.push({ kind: "response", endpoint: field.label, identity, jsonPath: field.path, excerpt: field.sample });
        evidence.push({ kind: "dom", url: observation.url, selector: block.selector, identity, excerpt: excerpt(block.text) });
      }
      const sources = [...new Set(reported.flatMap((block) => origins.get(block.selector)?.field?.label ?? []))];
      findings.push({
        ruleId: obscuredContent.id,
        layer: "surface",
        severity: "high",
        // Nothing traced, nobody to compare with and no word of an upgrade: a prompt to look.
        confidence: real.some((block) => origins.get(block.selector)?.confirmed === true) ? "high" : real.length === 0 && flow !== undefined && observation.tiers.length === 1 && !asks ? "low" : "medium",
        message:
          sources.length > 0
            ? `${observation.page.path} blurs ${reported.length} real value(s) for ${identity}; they come from ${sources.join(", ")} and are readable in the page`
            : `${observation.page.path} shows ${identity} ${reported.length} blurred or transparent text element(s); the text is readable in the DOM`,
        evidence,
        remediation: `Render placeholder text (e.g. "●●●") behind the blur for ${identity}, or nothing; send the real values only to tiers that may see them.`,
        helpUri: help(obscuredContent.id),
      });
    }
    return findings;
  },
};

function howConfirmed(fields: readonly UnseenField[], identity: string, top: string): string {
  return fields.every((field) => field.confirmed) ? `changing ${fields.length === 1 ? "it" : "them"} changes ${top}'s page and leaves ${identity}'s the same` : `${top}'s page shows ${fields.length === 1 ? "it" : "them"} and ${identity}'s does not`;
}

export const higherTierDataInResponse: SurfaceRule = {
  id: "surface/higher-tier-data-in-response",
  defaultSeverity: "high",
  defaultConfidence: "high",
  check(observation) {
    const findings: Finding[] = [];
    const top = observation.tiers[observation.tiers.length - 1] ?? "";
    for (const [identity, flow] of observation.flows ?? []) {
      const groups = new Map<string, UnseenField[]>();
      for (const field of flow.unseen) {
        // One finding per response, and one per list cut short in the browser.
        const key = `${field.label}\n${field.confirmed}\n${field.items === undefined ? "" : field.path}\n${field.menu === true}`;
        groups.set(key, [...(groups.get(key) ?? []), field]);
      }
      for (const fields of groups.values()) {
        const { label, items, confirmed, menu } = fields[0]!;
        const names = fields.map((field) => field.path);
        const listed = names.length > 4 ? `${names.slice(0, 4).join(", ")} and ${names.length - 4} more` : names.join(", ");
        const evidence: Evidence[] = [];
        for (const field of fields) {
          evidence.push({ kind: "response", endpoint: field.label, identity, jsonPath: field.path, excerpt: field.sample });
          if (field.hidden !== undefined) evidence.push({ kind: "dom", url: observation.url, selector: field.hidden.selector, identity, excerpt: `hidden by ${field.hidden.hiddenBy}` });
        }
        findings.push({
          ruleId: higherTierDataInResponse.id,
          layer: "surface",
          severity: menu === true ? "medium" : "high",
          confidence: confirmed ? "high" : "medium",
          message:
            items === undefined
              ? `${observation.page.path}: ${label} gives ${identity} data only ${top} is shown: ${listed} (${howConfirmed(fields, identity, top)})`
              : `${observation.page.path}: ${label} gives ${identity} all ${items.received} items of ${listed}, the page shows ${items.shown}, and ${top} sees the rest`,
          evidence,
          remediation:
            items === undefined
              ? `Decide on the server who is asking and leave ${fields.length === 1 ? "this field" : "these fields"} out of the response for ${identity}. Hiding ${fields.length === 1 ? "it" : "them"} in the page does not keep ${fields.length === 1 ? "it" : "them"} from anyone who opens DevTools.`
              : `Cut the list on the server for ${identity} (LIMIT ${items.shown}) instead of in the browser.`,
          helpUri: help(higherTierDataInResponse.id),
        });
      }
    }
    return findings;
  },
};

export const higherTierContentInScript: SurfaceRule = {
  id: "surface/higher-tier-content-in-script",
  defaultSeverity: "medium",
  defaultConfidence: "low",
  check(observation) {
    const findings: Finding[] = [];
    const topName = observation.tiers[observation.tiers.length - 1];
    const top = topName === undefined ? undefined : observation.snapshots.get(topName);
    if (!usable(top) || observation.tiers.length < 2) return findings;
    const topVisible = [...new Set(top.blocks.filter((block) => block.hiddenBy === null && block.text.length >= 24 && !block.text.endsWith("…")).map((block) => block.text))];
    for (const identity of observation.tiers.slice(0, -1)) {
      const snapshot = observation.snapshots.get(identity);
      if (!usable(snapshot)) continue;
      const held = new Set(snapshot.blocks.map((block) => block.text));
      const hits = topVisible
        .filter((text) => !held.has(text))
        .flatMap((text) => {
          const script = codeOf(snapshot).find((candidate) => inCode(candidate.text, text));
          return script === undefined ? [] : [{ text, path: script.path }];
        });
      if (hits.length === 0) continue;
      findings.push({
        ruleId: higherTierContentInScript.id,
        layer: "surface",
        severity: "medium",
        confidence: "low",
        message: `${observation.page.path}: ${hits.length} text(s) only ${topName} is shown are written in ${[...new Set(hits.map((hit) => hit.path))].join(", ")}, which ${identity} downloads`,
        evidence: hits.slice(0, 10).map((hit) => ({ kind: "file" as const, path: hit.path, excerpt: excerpt(hit.text) })),
        remediation: "Fine for labels and feature descriptions. If this is what people pay for, move it out of the JavaScript and serve it from an endpoint that checks the plan.",
        helpUri: help(higherTierContentInScript.id),
      });
    }
    return findings;
  },
};

export const unexplainedData: SurfaceRule = {
  id: "surface/unexplained-data",
  defaultSeverity: "medium",
  defaultConfidence: "low",
  check(observation) {
    const findings: Finding[] = [];
    for (const [identity, flow] of observation.flows ?? []) {
      if (flow.unexplained.length === 0) continue;
      const names = flow.unexplained.map((field) => (field.items === undefined ? field.path : `${field.path} (${field.items.received} items, ${field.items.shown} shown)`));
      findings.push({
        ruleId: unexplainedData.id,
        layer: "surface",
        severity: "medium",
        confidence: "low",
        message: `${observation.page.path} asks ${identity} to upgrade and received ${names.length} value(s) that change nothing on the page: ${names.slice(0, 6).join(", ")}${names.length > 6 ? ` and ${names.length - 6} more` : ""}`,
        evidence: flow.unexplained.slice(0, 20).map((field) => ({ kind: "response" as const, endpoint: field.label, identity, jsonPath: field.path, excerpt: field.sample })),
        remediation: "If any of these belong to the paid plan, stop sending them. Checking as a free and a paid account tells you which.",
        helpUri: help(unexplainedData.id),
      });
    }
    return findings;
  },
};

export const SURFACE_RULES: readonly SurfaceRule[] = [
  expectedAbsentPresent,
  higherTierDataInResponse,
  hiddenHigherTierContent,
  obscuredContent,
  higherTierContentInScript,
  unexplainedData,
];
