import assert from "node:assert/strict";
import test from "node:test";

import { inlineResponses, isDataScript, labelOf, normalizePath, parseFlight, parseJson } from "./record.ts";

test("two accounts' own records get one label", () => {
  assert.equal(normalizePath("/api/reports/8f0c2f6e-3e0b-4a57-9a39-9d2f6f1f2a11/pages/2"), "/api/reports/:id/pages/:id");
  assert.equal(normalizePath("/api/v2/reports/latest"), "/api/v2/reports/latest");
  assert.equal(labelOf("GET", "https://app.test/api/report?plan=free&t=1"), "GET /api/report");
  assert.equal(labelOf("POST", "https://app.test/graphql", JSON.stringify({ query: "query Report { a }" })), "POST /graphql (Report)");
  assert.equal(labelOf("POST", "https://app.test/graphql", JSON.stringify([{ operationName: "A", query: "" }, { operationName: "B", query: "" }])), "POST /graphql (A+B)");
  assert.equal(labelOf("POST", "https://app.test/api/x", "not json"), "POST /api/x");
});

test("JSON is read with a script-inclusion prefix, and prose is not JSON", () => {
  assert.deepEqual(parseJson(`)]}'\n{"a":1}`), { ok: true, value: { a: 1 } });
  assert.deepEqual(parseJson("true story"), { ok: false });
  assert.deepEqual(parseJson("<html>"), { ok: false });
});

test("React Server Component payloads give up their props and drop the markup", () => {
  const rows = parseFlight(['1:I["module","chunk"]', '0:["$","div",null,{"className":"x","children":["$","$L1",null,{"report":{"score":0.82},"ref":"$undefined"}]}]', "2:T1f,plain text"].join("\n"));
  assert.deepEqual(rows, [{ children: { report: { score: 0.82 } } }]);
});

test("embedded data is told apart from code, structured data for search engines and import maps", () => {
  const scripts = [
    { selector: "a", text: '{"props":{"pageProps":{"score":7}}}' },
    { selector: "b", text: '{"@context":"https://schema.org","name":"x"}' },
    { selector: "c", text: '{"imports":{}}' },
    { selector: "d", text: 'window.__STATE__ = {"score":8};' },
    { selector: "e", text: 'const price = 9; document.title = "x"' },
    { selector: "f", text: `self.__next_f.push([1,${JSON.stringify('0:["$","p",null,{"total":5}]\n')}])` },
  ];
  assert.deepEqual(inlineResponses(scripts).map((response) => response.label), ["page data (a)", "page data (window.__STATE__)", "page data (React Server Components)"]);
  assert.deepEqual(scripts.map((script) => isDataScript(script.text)), [true, true, true, true, false, true]);
});
