import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";

import { withTempDir } from "../test-support.ts";
import { browserCandidates, BrowserMissingError, Cdp, findBrowser } from "./chrome.ts";

test("looks where each system keeps Chrome, Edge and the browsers Playwright downloads", async () => {
  const windows = browserCandidates({ ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }, "win32");
  assert.ok(windows.includes("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"));
  assert.ok(windows.some((candidate) => candidate.endsWith("msedge.exe")), "Edge ships with Windows, so nobody on Windows has to install anything");
  assert.ok(browserCandidates({}, "darwin").includes("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"));
  await withTempDir({ "chromium-1200/chrome-linux/chrome": "", "chromium-99/chrome-linux/chrome": "", "firefox-1/firefox": "" }, async (root) => {
    const linux = browserCandidates({ PATH: "/usr/bin", PLAYWRIGHT_BROWSERS_PATH: root }, "linux");
    assert.equal(linux[0], "/usr/bin/google-chrome-stable");
    const downloaded = linux.filter((candidate) => candidate.startsWith(root) && candidate.endsWith("chrome-linux/chrome"));
    assert.deepEqual(downloaded.map((candidate) => candidate.includes("1200")), [true, false], "newest first");
  });
});

test("says how to get a browser, and names a wrong EVERSHIELD_CHROMIUM_PATH", () => {
  assert.throws(() => findBrowser({ EVERSHIELD_CHROMIUM_PATH: "/nope/chrome" }), /EVERSHIELD_CHROMIUM_PATH points at \/nope\/chrome/);
  assert.match(new BrowserMissingError().message, /npx playwright install chromium/);
});

test("messages split across reads are put back together; closing fails what is pending", async () => {
  const toBrowser = new PassThrough();
  const fromBrowser = new PassThrough();
  const cdp = new Cdp(toBrowser, fromBrowser);
  const events: unknown[] = [];
  const off = cdp.on("Page.loadEventFired", (params) => events.push(params));
  const answer = cdp.send("Runtime.evaluate", { expression: "1" }, "s1");
  const sent = JSON.parse(String(toBrowser.read()).replace(/\0$/, "")) as { id: number; sessionId: string };
  assert.equal(sent.sessionId, "s1");
  const wire = `${JSON.stringify({ method: "Page.loadEventFired", params: { text: "한글" } })}\0${JSON.stringify({ id: sent.id, result: { ok: true } })}\0`;
  const bytes = Buffer.from(wire);
  // Cut in the middle of a Korean character.
  const cut = bytes.indexOf(Buffer.from("글")) + 1;
  fromBrowser.write(bytes.subarray(0, cut));
  fromBrowser.write(bytes.subarray(cut));
  assert.deepEqual(await answer, { ok: true });
  assert.deepEqual(events, [{ text: "한글" }]);
  off();
  const refused = cdp.send("Nope.nope");
  const second = JSON.parse(String(toBrowser.read()).replace(/\0$/, "")) as { id: number };
  fromBrowser.write(`${JSON.stringify({ id: second.id, error: { message: "unknown" } })}\0`);
  await assert.rejects(refused, /Nope\.nope: unknown/);
  const pending = cdp.send("Page.navigate");
  cdp.close("gone");
  await assert.rejects(pending, /gone/);
  await assert.rejects(cdp.send("Page.navigate"), /gone/);
});
