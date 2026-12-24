/**
 * The `--html` report: one self-contained file, no scripts, nothing loaded
 * from anywhere. Every value comes from the audited app, so every value is
 * escaped, and the page forbids scripts outright.
 */
import type { Evidence, Finding } from "../index.ts";
import type { SurfaceResult } from "../surface/run.ts";
import { describe } from "./check.ts";
import { type Gate, isBlocking } from "./index.ts";

const esc = (text: string): string => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const CSS = `
:root{--paper:#fff;--ink:#14181f;--soft:#5b6472;--line:#dfe3ea;--wash:#f4f6f9;--leak:#c0262d;--ok:#1c7a4a;--look:#8a5a00}
@media (prefers-color-scheme:dark){:root{--paper:#12151a;--ink:#e8ebf0;--soft:#9aa3b2;--line:#2a303a;--wash:#1a1f27;--leak:#ff7b7f;--ok:#5fd39b;--look:#e6b45a}}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.6 system-ui,"Apple SD Gothic Neo","Malgun Gothic",sans-serif}
main{max-width:1080px;margin:0 auto;padding:48px 24px 96px}
h1{font-size:30px;line-height:1.25;margin:0 0 8px;letter-spacing:-.01em;text-wrap:balance}
h2{font-size:22px;margin:0 0 20px;overflow-wrap:anywhere}
h3{font-size:18px;line-height:1.4;margin:0 0 12px}
p{margin:0 0 12px;max-width:70ch}
.meta,figcaption,.how{color:var(--soft)}
section{border-top:1px solid var(--line);margin-top:48px;padding-top:32px}
article{margin:0 0 36px}
.leak h3{color:var(--leak)}.look h3{color:var(--look)}
.pictures{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,420px),1fr));gap:20px;margin:0 0 32px}
figure{margin:0}figure img{display:block;width:100%;max-height:620px;object-fit:cover;object-position:top;border:1px solid var(--line);background:#fff}
figcaption{padding-top:8px;font-size:14px}
.scroll{overflow-x:auto;margin:0 0 12px}
table{border-collapse:collapse;min-width:min(100%,480px);font-size:15px}
caption{text-align:left;font-weight:600;padding:0 0 6px;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14px}
td{border-top:1px solid var(--line);padding:8px 20px 8px 0;vertical-align:top;overflow-wrap:anywhere}
td:first-child{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14px}
.fix{background:var(--wash);padding:12px 16px}
.held{color:var(--ok)}
`;

function values(evidence: readonly Evidence[]): string {
  const byEndpoint = new Map<string, string[]>();
  const loose: string[] = [];
  evidence.forEach((item, index) => {
    if (item.kind === "response") {
      const next = evidence[index + 1];
      const place = next?.kind === "dom" ? next.selector : "";
      byEndpoint.set(item.endpoint, [...(byEndpoint.get(item.endpoint) ?? []), `<tr><td>${esc(item.jsonPath)}</td><td>${esc(item.excerpt ?? "")}</td><td class="meta">${place === "" ? "not in the page" : `in the page at ${esc(place)}`}</td></tr>`]);
    } else if (evidence[index - 1]?.kind !== "response") {
      loose.push(`<tr><td>${esc(item.kind === "dom" ? item.selector : item.path)}</td><td>${esc(item.excerpt ?? "")}</td></tr>`);
    }
  });
  const tables = [...byEndpoint].map(([endpoint, rows]) => `<div class="scroll"><table><caption>${esc(endpoint)}</caption>${rows.join("")}</table></div>`);
  if (loose.length > 0) tables.push(`<div class="scroll"><table>${loose.join("")}</table></div>`);
  return tables.join("");
}

function card(finding: Finding, gate: Gate, top: string): string {
  const blocks = isBlocking(finding, gate);
  const { title } = describe(finding, top);
  return `<article class="${blocks ? "leak" : "look"}"><h3>${esc(title.charAt(0).toUpperCase() + title.slice(1))}</h3>${values(finding.evidence)}${finding.remediation === undefined ? "" : `<p class="fix"><b>${blocks ? "Fix" : "Look"}</b> ${esc(finding.remediation)}</p>`}</article>`;
}

export function renderHtml(result: SurfaceResult, gate: Gate): string {
  const blocking = result.findings.filter((finding) => isBlocking(finding, gate));
  const top = result.identities[result.identities.length - 1] ?? "";
  const leaks = `${blocking.length} ${blocking.length === 1 ? "leak" : "leaks"}`;
  const headline = blocking.length === 0 ? "No leaks found" : `${leaks} on ${new Set(blocking.map((finding) => finding.page)).size} of ${result.pages.length} ${result.pages.length === 1 ? "page" : "pages"}`;
  const sections = result.pages.map((page) => {
    const findings = result.findings.filter((finding) => finding.page === page.path);
    const held = Object.entries(page.withheld).map(([identity, fields]) => `<p class="held">Held back from ${esc(identity)} on the server: ${esc([...new Set(fields.map((field) => field.path))].join(", "))}</p>`);
    if (findings.length === 0 && held.length === 0) return "";
    const pictures = (result.pictures ?? [])
      .filter((picture) => picture.page === page.path)
      .map((picture) => {
        const figure = (data: string, caption: string): string => `<figure><img alt="${esc(caption)}" src="data:image/jpeg;base64,${data}"><figcaption>${esc(caption)}</figcaption></figure>`;
        return `<div class="pictures">${figure(picture.seen, `What ${picture.identity} sees`)}${picture.lifted === undefined ? "" : figure(picture.lifted, `The same page with the blur lifted, from the same data`)}</div>`;
      });
    return `<section><h2>${esc(page.path)}</h2>${pictures.join("")}${findings.map((finding) => card(finding, gate, top)).join("")}${held.join("")}</section>`;
  });
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<meta name="robots" content="noindex"><title>${esc(headline)}: ${esc(result.target)}</title><style>${CSS}</style></head>
<body><main><h1>${esc(headline)}</h1>
<p class="meta">${esc(result.target)} as ${esc(result.identities.join(", "))}${result.identities.length > 1 ? `, compared with what ${esc(top)} is shown` : ""}. ${esc(result.finishedAt.slice(0, 16).replace("T", " "))} UTC, evershield ${esc(result.version)}.</p>
<p class="how">Values were checked by loading each page again from a recording with those values changed, and watching whose page moved. This file holds real data from the app; share it as you would share that.</p>
${sections.join("\n")}
</main></body></html>
`;
}
