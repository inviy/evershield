import assert from "node:assert/strict";
import test from "node:test";

import type { RecordedResponse } from "./types.ts";
import { altered, distinctive, fieldsOf, isDictionary, PageText, snake, UPSELL } from "./values.ts";

const respond = (json: unknown, label = "GET /api/x"): RecordedResponse => ({ label, via: "http", status: 200, json });
const paths = (json: unknown, label?: string) => [...fieldsOf([respond(json, label)]).values()].map((field) => `${field.path}:${field.kind}`);

test("content is kept; ids, dates, flags and what decides the view are not", () => {
  assert.deepEqual(
    paths({
      id: "8f0c2f6e-3e0b-4a57-9a39-9d2f6f1f2a11", created_at: "2026-12-01T09:00:00Z", plan: "free", credits: 3, remainingUploads: 2, isPro: false,
      entitlements: { reports: "full" }, status: "done", score: 0.82, advice: "Lead with the result.", grade: "B2", file: "https://cdn.example.test/a.pdf",
      items: [{ title: "One more thing", sort: 1 }], masked: "●●●●", empty: "", none: null, nothing: 0, cta: "Upgrade to Pro",
    }),
    ["score:number", "advice:text", "grade:word", "file:url", "items[].title:text"],
  );
  assert.equal(snake("stripeSecretKey"), "stripe_secret_key");
  assert.equal(fieldsOf([{ ...respond({ score: 3 }), status: 500 }]).size, 0, "an error page's JSON is not the page's data");
});

test("interface wording sent as JSON is not data", () => {
  const words = { report: { title: "Report", intro: "Every metric" }, nav: { home: "Home" } };
  assert.equal(isDictionary(words, "GET /locales/en.json"), true);
  assert.equal(isDictionary(words, "GET /api/report"), false);
  assert.equal(isDictionary({ messages: [{ body: "hello" }] }, "GET /api/messages"), false, "a list of chat messages is data");
  assert.deepEqual(paths(words, "GET /locales/en.json"), []);
});

test("a number is found however the page prints it, and only as a whole number", () => {
  const page = new PageText(["Burstiness 0.82", "1,234 words", "82% clear", "12.4K views", "Total ₩19,900"]);
  for (const value of [0.8237, 1234, 0.82, 12412, 19900]) assert.equal(page.shows("number", value), true, String(value));
  for (const value of [0.71, 123, 9900, 3]) assert.equal(page.shows("number", value), false, String(value));
  assert.equal(new PageText(["Finish in 0 steps"]).shows("number", 0.0004), false, "rounding to nothing proves nothing");
});

test("text is found through markdown, truncation and paragraphs; a bare word only as a word", () => {
  const page = new PageText(["Readers stop at the third paragraph.", "Verdict: strong"]);
  assert.equal(page.shows("text", "## Note\nReaders stop at the third paragraph."), true);
  assert.equal(page.shows("word", "strong"), true);
  assert.equal(page.shows("word", "stron"), false);
});

test("what counts as evidence without an experiment", () => {
  assert.equal(distinctive("number", 0.8237), true);
  assert.equal(distinctive("number", 7), false);
  assert.equal(distinctive("number", 1000), false, "round numbers are everywhere");
  assert.equal(distinctive("text", "Lead with the result."), true);
  assert.equal(distinctive("word", "strong"), false);
});

test("an altered value keeps its shape and prints differently at any rounding", () => {
  for (const value of [0.82, 0.12, 1, 7, 64, 100, 1234, 19900, -3, 41.27]) {
    const next = altered(value) as number;
    assert.equal(typeof next, "number");
    assert.equal(Number.isInteger(next), Number.isInteger(value), `${value} → ${next}`);
    assert.notEqual(Math.round(next * 10), Math.round(value * 10), `${value} → ${next}`);
    if (value > 0 && value < 1) assert.ok(next > 0 && next < 1, "a share stays a share");
  }
  assert.equal(altered("12.5"), "17.13");
  assert.equal(altered("1,200"), "1,645");
  assert.equal(altered("https://cdn.example.test/a.pdf?sig=1"), "https://cdn.example.test/a.pdf?sig=1&evershield=1");
  assert.equal(altered("Readers stop here"), "ZqReaders stop here");
});

test("asking for an upgrade is recognised in several languages, ordinary words are not", () => {
  for (const text of ["Upgrade to Pro", "Unlock the chart", "유료 플랜에서 볼 수 있어요", "업그레이드하고 보기", "プレミアムで表示"]) assert.ok(UPSELL.test(text), text);
  for (const text of ["Your upgraded kitchen", "Go to projects", "무료 체험"]) assert.ok(!UPSELL.test(text), text);
});
