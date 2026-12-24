/** The report `evershield check` prints: page by page, in plain words. */
import type { Evidence, Finding } from "../index.ts";
import type { PageSummary, SurfaceResult } from "../surface/run.ts";
import { type Gate, isBlocking } from "./index.ts";

export interface CheckReportOptions {
  color?: boolean;
  /** Signed-in accounts were compared, so the "compare two accounts" advice is not needed. */
  compared: boolean;
}

type Paint = (text: string) => string;

function painter(on: boolean): Record<"red" | "green" | "dim" | "bold" | "yellow", Paint> {
  const wrap = (open: number, close: number): Paint => (text) => (on ? `\u001b[${open}m${text}\u001b[${close}m` : text);
  return { red: wrap(31, 39), green: wrap(32, 39), yellow: wrap(33, 39), dim: wrap(2, 22), bold: wrap(1, 22) };
}

const HIDING: Record<string, string> = {
  blur: "blurred on the page",
  "backdrop-blur": "under a frosted panel on the page",
  "transparent-text": "transparent on the page",
  opacity: "invisible on the page",
  display: "in the page, not displayed",
  visibility: "in the page, not displayed",
  clipped: "in the page, cut off",
  "zero-size": "in the page, with no size",
};

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;
const join = (names: readonly string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

interface Row {
  name: string;
  value: string;
  note: string;
}

/** Response evidence, each followed by where the value hides in the page if it does. */
function rows(evidence: readonly Evidence[]): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  evidence.forEach((item, index) => {
    if (item.kind !== "response") return;
    const next = evidence[index + 1];
    const by = next?.kind === "dom" ? /^hidden by (.+)$/.exec(next.excerpt ?? "")?.[1] : undefined;
    const list = out.get(item.endpoint) ?? [];
    if (!list.some((row) => row.name === item.jsonPath)) list.push({ name: item.jsonPath, value: item.excerpt ?? "", note: by === undefined ? "" : (HIDING[by] ?? "") });
    out.set(item.endpoint, list);
  });
  return out;
}

function table(evidence: readonly Evidence[], indent: string, paint: ReturnType<typeof painter>, limit = 8): string[] {
  const lines: string[] = [];
  for (const [endpoint, list] of rows(evidence)) {
    lines.push(`${indent}${paint.bold(endpoint)}`);
    const width = Math.min(36, Math.max(...list.map((row) => row.name.length)));
    for (const row of list.slice(0, limit)) lines.push(`${indent}  ${row.name.padEnd(width)}  ${row.value}${row.note === "" ? "" : paint.dim(`  (${row.note})`)}`);
    if (list.length > limit) lines.push(`${indent}  ${paint.dim(`and ${list.length - limit} more`)}`);
  }
  return lines;
}

export interface Entry {
  title: string;
  body: string[];
  fix: string;
}

export function describe(finding: Finding, top: string, paint: ReturnType<typeof painter> = painter(false)): Entry {
  const identity = finding.evidence.find((item): item is Exclude<Evidence, { kind: "file" }> => item.kind !== "file")?.identity ?? "a visitor";
  const values = table(finding.evidence, "      ", paint);
  const fix = finding.remediation ?? "";
  switch (finding.ruleId) {
    case "surface/higher-tier-data-in-response": {
      const cut = /gives .+ all (\d+) items .+ shows (\d+)/.exec(finding.message);
      if (cut !== null) return { title: `${identity} receives all ${cut[1]} items of a list and the page shows ${cut[2]}; ${top} sees the rest`, body: [...values, `      ${paint.dim(`Checked by changing the items past ${cut[2]}: ${top}'s page changed, ${identity}'s did not.`)}`], fix };
      const how = finding.confidence === "high" ? `Checked by changing these values: ${top}'s page changed, ${identity}'s did not.` : `Read from the page's embedded data: ${top}'s page shows these values, ${identity}'s does not.`;
      return { title: `${identity} already receives data only ${top} is shown`, body: [...values, `      ${paint.dim(how)}`], fix };
    }
    case "surface/obscured-content": {
      const texts = finding.evidence.flatMap((item) => (item.kind === "dom" ? [`      "${item.excerpt ?? ""}"`] : []));
      return { title: values.length > 0 ? `real values sit behind a blur for ${identity}` : `readable text sits behind a blur for ${identity}`, body: [...values, ...(values.length > 0 ? [] : texts.slice(0, 6)), `      ${paint.dim(finding.confidence === "high" ? "Checked by changing these values: the blurred text changed with them." : values.length > 0 ? "Read from the page's embedded data: the blurred text holds these values." : "Not traced to a response or to the page's code. Fine if this text is made up.")}`], fix };
    }
    case "surface/hidden-higher-tier-content": {
      const first = finding.evidence[0];
      const where = /\(([^()]+)\)$/.exec(finding.message)?.[1] ?? "hidden";
      return { title: `text only ${top} is shown is in ${identity}'s page`, body: [`      "${first?.excerpt ?? ""}"${paint.dim(`  (${where})`)}`], fix };
    }
    case "response/sensitive-field":
      return { title: "a response carries a password, key or token", body: values, fix };
    case "surface/unexplained-data":
      return { title: `this page asks for an upgrade, and received values it does nothing with`, body: values, fix };
    case "surface/higher-tier-content-in-script":
      return { title: `text only ${top} is shown is written in the JavaScript ${identity} downloads`, body: finding.evidence.slice(0, 4).map((item) => `      "${item.excerpt ?? ""}"`), fix };
    default:
      return { title: finding.message, body: [], fix };
  }
}

function pageLines(page: PageSummary, findings: readonly Finding[], result: SurfaceResult, gate: Gate, paint: ReturnType<typeof painter>): string[] {
  const top = result.identities[result.identities.length - 1]!;
  const lines: string[] = [];
  // Several findings of one kind read as one: same title, same fix.
  const groups = new Map<string, { entry: Entry; bodies: string[][]; blocks: boolean }>();
  for (const finding of findings) {
    const entry = describe(finding, top, paint);
    const blocks = isBlocking(finding, gate);
    const key = `${blocks}${entry.title}`;
    const group = groups.get(key) ?? { entry, bodies: [], blocks };
    group.bodies.push(entry.body);
    groups.set(key, group);
  }
  for (const { entry, bodies, blocks } of [...groups.values()].sort((a, b) => Number(b.blocks) - Number(a.blocks))) {
    lines.push(`  ${blocks ? paint.red("✖") : paint.yellow("•")} ${blocks ? paint.bold(entry.title) : entry.title}`);
    lines.push(...bodies.flat().filter((line, index, all) => all.indexOf(line) === index || !line.includes("Checked by")));
    lines.push(`      ${paint.bold(blocks ? "Fix:" : "Look:")} ${entry.fix}`, "");
  }
  for (const [identity, fields] of Object.entries(page.withheld)) {
    const names = [...new Set(fields.map((field) => field.path))];
    lines.push(`  ${paint.green("✓")} held back from ${identity} on the server: ${names.slice(0, 6).join(", ")}${names.length > 6 ? ` and ${names.length - 6} more` : ""}`);
  }
  if (page.standIns > 0) lines.push(`  ${paint.green("✓")} ${plural(page.standIns, "blurred text")} ${page.standIns === 1 ? "is" : "are"} a stand-in, not data`);
  for (const [identity, where] of Object.entries(page.redirected)) lines.push(`  ${paint.dim(`${identity} is sent to ${where}`)}`);
  for (const [identity, why] of Object.entries(page.failed)) lines.push(`  ${paint.dim(`not checked as ${identity}: ${why}`)}`);
  return lines;
}

/** Accounts were to be compared and every one of them saw the same pages: that is not a pass. */
export function nothingCompared(result: SurfaceResult): boolean {
  return result.identities.length > 1 && result.sameAsTop.length === result.identities.length - 1;
}

export function renderCheck(result: SurfaceResult, gate: Gate, options: CheckReportOptions): string {
  const paint = painter(options.color === true);
  const lines = [`${paint.bold("evershield")} ${result.version}  ${result.target}  ${plural(result.pagesAudited, "page")} as ${join(result.identities)}`, ""];
  const quiet: string[] = [];
  for (const page of result.pages) {
    const own = pageLines(page, result.findings.filter((finding) => finding.page === page.path), result, gate, paint);
    if (own.length === 0) {
      quiet.push(page.path);
      continue;
    }
    lines.push(paint.bold(page.path), ...own);
    if (lines[lines.length - 1] !== "") lines.push("");
  }
  if (quiet.length > 0) lines.push(`${paint.green("✓")} nothing to report on ${quiet.length > 8 ? `${quiet.slice(0, 8).join(", ")} and ${quiet.length - 8} more` : join(quiet)}`, "");

  const blocking = result.findings.filter((finding) => isBlocking(finding, gate));
  const affected = new Set(blocking.map((finding) => finding.page)).size;
  const responses = result.pages.reduce((sum, page) => sum + page.responses, 0);
  const basis = `${plural(responses, "response")} read, ${plural(result.replays, "page load")} replayed with changed values`;
  const top = result.identities[result.identities.length - 1]!;
  const where = result.pagesAudited === 1 ? "this page" : `all ${result.pagesAudited} pages`;
  if (blocking.length > 0) lines.push(paint.red(paint.bold(`${plural(blocking.length, "leak")} on ${plural(affected, "page")}.`)) + paint.dim(` ${basis}.`));
  else if (nothingCompared(result)) lines.push(paint.yellow(paint.bold("Nothing was compared.")) + ` ${join(result.sameAsTop)} and ${top} saw the same thing on ${where}.`);
  else lines.push(paint.green(paint.bold("No leaks found.")) + paint.dim(` ${basis}.`));
  if (result.sameAsTop.length > 0) {
    if (blocking.length > 0 || !nothingCompared(result)) lines.push(paint.yellow(`! ${join(result.sameAsTop)} and ${top} saw the same thing on ${where}.`));
    lines.push(`  Name a page that differs between them (--page /report), or sign in again if a session ran out (npx evershield login ${top}).`);
  }
  if (result.ignored > 0) lines.push(paint.dim(`${plural(result.ignored, "finding")} ignored by your config.`));
  if (!options.compared) {
    lines.push(
      "",
      "This looked at the app as someone who is not signed in. The check that finds the most compares two accounts:",
      "  npx evershield login free     sign in with a free account in the window that opens",
      "  npx evershield login pro      the same with a paid one",
      "  npx evershield check          compares them",
    );
  }
  return `${lines.join("\n")}\n`;
}
