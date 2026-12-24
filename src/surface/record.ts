/**
 * Turn what the browser received into JSON the rules can compare between
 * accounts: API responses, and JSON that frameworks embed in the document.
 */
import type { RecordedResponse, ScriptText } from "./types.ts";

export const ID_SEGMENT = /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|[A-Za-z0-9_-]*\d[A-Za-z0-9_-]{14,}|c[a-z0-9]{24}|(?:[a-z]{2,8}_)[A-Za-z0-9]{10,})$/;

/** "/api/reports/8f3c…/pages/2" → "/api/reports/:id/pages/:id", so two accounts' own records line up. */
export function normalizePath(pathname: string): string {
  return pathname
    .split("/")
    .map((segment) => (ID_SEGMENT.test(decode(segment)) ? ":id" : segment))
    .join("/");
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function graphqlOperation(postData: string | undefined): string | undefined {
  if (postData === undefined || !/"(?:query|operationName)"/.test(postData.slice(0, 100_000))) return undefined;
  try {
    const parsed = JSON.parse(postData) as unknown;
    const names = (Array.isArray(parsed) ? parsed : [parsed]).map((entry) => {
      const operation = entry as { operationName?: unknown; query?: unknown };
      if (typeof operation.operationName === "string" && operation.operationName !== "") return operation.operationName;
      return typeof operation.query === "string" ? /\b(?:query|mutation)\s+(\w+)/.exec(operation.query)?.[1] : undefined;
    });
    const named = names.filter((name): name is string => name !== undefined);
    return named.length > 0 ? named.join("+") : undefined;
  } catch {
    return undefined;
  }
}

export function labelOf(method: string, url: string, postData?: string): string {
  const { pathname } = new URL(url);
  const operation = method === "POST" ? graphqlOperation(postData) : undefined;
  return `${method} ${normalizePath(pathname)}${operation === undefined ? "" : ` (${operation})`}`;
}

export function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  const trimmed = text.trimStart();
  // Some APIs prefix JSON to defeat script inclusion: )]}',
  const body = trimmed.startsWith(")]}'") ? trimmed.slice(trimmed.indexOf("\n") + 1) : trimmed;
  if (!/^[[{"\d-]|^(?:true|false|null)\b/.test(body)) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(body) };
  } catch {
    return { ok: false };
  }
}

/**
 * React Server Component payload ("flight"): lines of `<hex id>:<JSON>`.
 * Rows that are not JSON (module references, text chunks) are skipped.
 */
export function parseFlight(text: string): unknown[] {
  const rows: unknown[] = [];
  for (const line of text.split("\n")) {
    const match = /^[0-9a-f]+:([[{].*)$/.exec(line);
    if (match === null) continue;
    const parsed = parseJson(match[1]!);
    if (parsed.ok) rows.push(propsOf(parsed.value));
  }
  return rows.filter((row) => row !== undefined);
}

/** Keep the data in an element tree and drop the markup: `["$", tag, key, props]` becomes its props without class names. */
function propsOf(node: unknown): unknown {
  if (Array.isArray(node)) {
    if (node[0] === "$" && node.length >= 4) return propsOf(node[3]);
    const kept = node.map(propsOf).filter((item) => item !== undefined);
    return kept.length > 0 ? kept : undefined;
  }
  if (typeof node === "object" && node !== null) {
    const entries = Object.entries(node)
      .filter(([key]) => key !== "className" && key !== "style" && key !== "href" && key !== "src")
      .map(([key, value]) => [key, propsOf(value)] as const)
      .filter(([, value]) => value !== undefined);
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  }
  // "$L5", "$undefined": references into other rows, not data.
  return typeof node === "string" && /^\$/.test(node) ? undefined : node;
}

/** Whether an inline script is data the server embedded, as opposed to code that ships the same for everyone. */
export function isDataScript(text: string): boolean {
  return /^\s*[[{]/.test(text) || /__next_f\b/.test(text.slice(0, 200)) || /^\s*(?:window|self|globalThis)\.[\w$]+\s*=\s*[[{"]/.test(text) || /^\s*(?:window|self|globalThis)\.[\w$]+\s*=\s*JSON\.parse/.test(text);
}

const FLIGHT_PUSH = /self\.__next_f\.push\(\s*(\[[\s\S]*\])\s*\)/;

/** JSON embedded in the document, as responses the rules can read. */
export function inlineResponses(scripts: readonly ScriptText[]): RecordedResponse[] {
  const out: RecordedResponse[] = [];
  let flight = "";
  for (const script of scripts) {
    const push = FLIGHT_PUSH.exec(script.text);
    if (push !== null) {
      const parsed = parseJson(push[1]!);
      const chunk = parsed.ok && Array.isArray(parsed.value) ? parsed.value[1] : undefined;
      if (typeof chunk === "string") flight += chunk;
      continue;
    }
    if (/^\s*[[{]/.test(script.text)) {
      const parsed = parseJson(script.text);
      if (!parsed.ok || typeof parsed.value !== "object" || parsed.value === null) continue;
      // Structured data for search engines is public by design, and import maps are not data.
      if ("@context" in parsed.value || "imports" in parsed.value) continue;
      out.push({ label: `page data (${script.selector})`, via: "inline", status: 200, json: parsed.value });
      continue;
    }
    const assigned = /^\s*(?:window|self|globalThis)\.([\w$]+)\s*=\s*(\{[\s\S]*\})\s*;?\s*$/.exec(script.text);
    if (assigned !== null) {
      const parsed = parseJson(assigned[2]!);
      if (parsed.ok) out.push({ label: `page data (window.${assigned[1]})`, via: "inline", status: 200, json: parsed.value });
    }
  }
  if (flight !== "") {
    const rows = parseFlight(flight);
    if (rows.length > 0) out.push({ label: "page data (React Server Components)", via: "inline", status: 200, json: rows });
  }
  return out;
}
