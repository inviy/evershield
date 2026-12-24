import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";

import { findRunningApps, isLocal, parseAddress, resolveCheck, startApp } from "./check.ts";
import { run } from "./cli.ts";
import { parseConfig } from "./config.ts";
import { startDemoServer } from "./demo.ts";
import { rankNames, savedSignIns, validName } from "./login.ts";
import { DEFAULT_GATE } from "./report/index.ts";
import { renderCheck } from "./report/check.ts";
import { renderHtml } from "./report/html.ts";
import type { SurfaceResult } from "./surface/run.ts";
import { withTempDir } from "./test-support.ts";

const noConfig = { ignore: [] };

test("the command line opens this computer and nothing else", () => {
  for (const local of ["http://localhost:3000", "https://127.0.0.1:8443/a", "http://[::1]:3000", "http://app.localhost", "https://shop.test"]) assert.equal(isLocal(new URL(local)), true, local);
  for (const remote of ["https://example.com", "http://localhost.example.com", "http://127.0.0.1.example.com", "http://10.0.0.2", "http://192.168.0.4:3000", "http://mytest"]) assert.equal(isLocal(new URL(remote)), false, remote);
  assert.equal(parseAddress("3000").toString(), "http://localhost:3000/");
  assert.equal(parseAddress("4321/report?tab=a").toString(), "http://localhost:4321/report?tab=a");
  assert.equal(parseAddress("localhost:3000/report").toString(), "http://localhost:3000/report");
  assert.throws(() => parseAddress("https://example.com/x"), /"baseUrl": "https:\/\/example\.com"/, "says how to name a deployed app");
  assert.throws(() => parseAddress("http://user@example.com:3000#localhost"), /not on this computer/);
});

test("accounts: saved sign-ins are found and ordered, one alone is compared with a visitor", async () => {
  assert.deepEqual(rankNames(["pro", "free", "admin"]), ["free", "pro", "admin"]);
  assert.equal(rankNames(["pro", "kim"]), undefined);
  assert.equal(validName("../pro"), false);
  assert.equal(validName("pro_2"), true);
  await withTempDir({ ".evershield/pro/Default/x": "", ".evershield/free/Default/x": "", ".evershield/broken/x": "" }, async (cwd) => {
    assert.deepEqual(savedSignIns(cwd).sort(), ["free", "pro"]);
    const both = await resolveCheck({ cwd, address: "3000/report", config: noConfig, configSource: null });
    assert.deepEqual(both.surface.tiers, ["free", "pro"]);
    assert.deepEqual(both.surface.identities.pro, { profile: path.join(cwd, ".evershield", "pro") });
    assert.deepEqual(both.surface.pages, [{ path: "/report" }]);
    const one = await resolveCheck({ cwd, address: "3000", as: ["pro"], pages: ["report"], config: noConfig, configSource: null });
    assert.deepEqual(one.surface.tiers, ["visitor", "pro"]);
    assert.deepEqual(one.surface.pages, [{ path: "/report" }]);
    await assert.rejects(resolveCheck({ cwd, address: "3000", as: ["free", "admin"], config: noConfig, configSource: null }), /npx evershield login admin/);
  });
  await withTempDir({ ".evershield/kim/Default/x": "", ".evershield/pro/Default/x": "" }, async (cwd) => {
    await assert.rejects(resolveCheck({ cwd, address: "3000", config: noConfig, configSource: null }), /which has less access first: --as/);
  });
});

test("a config may be only an address, and a deployed one is allowed there", async () => {
  const config = parseConfig({ surface: { baseUrl: "https://app.example.com" } }, "test");
  assert.deepEqual(config.surface, { baseUrl: "https://app.example.com", tiers: ["visitor"], identities: { visitor: {} }, pages: [{ path: "/" }] });
  const target = await resolveCheck({ cwd: "/nowhere", config, configSource: "test" });
  assert.equal(target.surface.baseUrl, "https://app.example.com");
});

test("finds a running app by its port, and only if it serves pages", async () => {
  const api = createServer((_request, response) => response.writeHead(200, { "content-type": "application/json" }).end("{}"));
  await new Promise<void>((resolve) => api.listen(0, "localhost", resolve));
  const app = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html" }).end("<p>hi</p>"));
  await new Promise<void>((resolve) => app.listen(0, "localhost", resolve));
  const [apiPort, appPort] = [api, app].map((server) => (server.address() as AddressInfo).port);
  try {
    assert.deepEqual(await findRunningApps([apiPort!, appPort!]), [`http://localhost:${appPort}`]);
  } finally {
    api.close();
    app.close();
  }
});

test("--start shows why an app did not come up, and stops one that did", { timeout: 60_000 }, async () => {
  const free = createServer();
  await new Promise<void>((resolve) => free.listen(0, "127.0.0.1", resolve));
  const { port } = free.address() as AddressInfo;
  await new Promise<void>((resolve) => free.close(() => resolve()));
  const url = `http://127.0.0.1:${port}/`;
  await assert.rejects(startApp(`node -e "console.error('no database'); process.exit(3)"`, url, process.env), /ended before[\s\S]*no database/);
  await withTempDir({ "app.cjs": `require("http").createServer((q, r) => r.end("up")).listen(${port}, "127.0.0.1")` }, async (root) => {
    const app = await startApp(`node "${path.join(root, "app.cjs")}"`, url, process.env);
    assert.equal(await (await fetch(url)).text(), "up");
    await app.stop();
    await assert.rejects(fetch(url));
  });
});

const result = (over: Partial<SurfaceResult>): SurfaceResult => ({
  version: "0.0.0", layer: "surface", target: "http://localhost:3000", identities: ["free", "pro"], pagesAudited: 2, snapshotsEvaluated: 4, replays: 3, sameAsTop: [], ignored: 0, warnings: [], startedAt: "2026-12-24T00:00:00.000Z", finishedAt: "2026-12-24T00:00:01.000Z", findings: [],
  pages: [
    { path: "/report", evaluated: ["free", "pro"], redirected: {}, failed: {}, responses: 2, withheld: { free: [{ label: "GET /api/report", via: "http", path: "benchmark", sample: "7" }] }, standIns: 1 },
    { path: "/pricing", evaluated: ["free", "pro"], redirected: {}, failed: {}, responses: 0, withheld: {}, standIns: 0 },
  ],
  ...over,
});
const leak = {
  ruleId: "surface/higher-tier-data-in-response", layer: "surface" as const, severity: "high" as const, confidence: "high" as const, page: "/report",
  message: "/report: GET /api/report gives free data only pro is shown: burstiness",
  evidence: [{ kind: "response" as const, endpoint: "GET /api/report", identity: "free", jsonPath: "burstiness", excerpt: "0.44" }, { kind: "dom" as const, url: "http://localhost:3000/report", selector: "#b", identity: "free", excerpt: "hidden by blur" }],
  remediation: "Leave it out.",
};

test("the report says who holds what, how that was checked, and what is fine", () => {
  const text = renderCheck(result({ findings: [leak] }), DEFAULT_GATE, { compared: true });
  assert.match(text, /✖ free already receives data only pro is shown/);
  assert.match(text, /burstiness {2}0\.44 {2}\(blurred on the page\)/);
  assert.match(text, /pro's page changed, free's did not/);
  assert.match(text, /✓ held back from free on the server: benchmark/);
  assert.match(text, /✓ 1 blurred text is a stand-in/);
  assert.match(text, /✓ nothing to report on \/pricing/);
  assert.match(text, /1 leak on 1 page\./);
  assert.ok(!text.includes("\u001b"), "no colours unless asked");
  const same = renderCheck(result({ sameAsTop: ["free"] }), DEFAULT_GATE, { compared: true });
  assert.match(same, /Nothing was compared\. free and pro saw the same thing on all 2 pages/);
  assert.ok(!same.includes("No leaks found"), "an expired sign-in is not a pass");
  assert.match(renderCheck(result({ identities: ["visitor"] }), DEFAULT_GATE, { compared: false }), /npx evershield login pro/);
});

test("the HTML report cannot be scripted by the app it reports on", () => {
  const nasty = `<img src=x onerror="alert(1)">'`;
  const html = renderHtml(
    result({
      findings: [{ ...leak, page: "/report", evidence: [{ kind: "response", endpoint: nasty, identity: nasty, jsonPath: nasty, excerpt: nasty }], remediation: nasty }],
      pictures: [{ page: "/report", identity: nasty, seen: "AAAA" }],
      target: nasty,
    }),
    DEFAULT_GATE,
  );
  assert.ok(!html.includes("<img src=x"));
  assert.match(html, /default-src 'none'/);
  assert.ok(!/<script/i.test(html));
});

/** The demo app with two accounts on the same plan. */
async function withTempDirConfig<T>(body: (config: string) => Promise<T>): Promise<T> {
  const app = await startDemoServer("fixed");
  let out: T | undefined;
  try {
    await withTempDir({ "c.json": JSON.stringify({ surface: { baseUrl: app.origin, tiers: ["free", "plus"], identities: { free: {}, plus: {} } } }) }, async (root) => {
      out = await body(path.join(root, "c.json"));
    });
  } finally {
    await app.close();
  }
  return out!;
}

// Five full checks in a row: about 20 s on Linux, 44 to 58 s on the Windows runner next to the other tests.
test("check runs end to end on the demo app, as a visitor", { timeout: 180_000 }, async (t) => {
  const app = await startDemoServer("leaky");
  try {
    const checked = await run(["check", app.origin, "--pages", "1"]);
    if (checked.code === 2 && /none was found/.test(checked.stderr) && process.env.CI === undefined) return t.skip("no browser");
    assert.equal(checked.code, 1, checked.stderr);
    assert.match(checked.stdout, /real values sit behind a blur for visitor/);
    assert.match(checked.stdout, /burstiness/);
    const json = JSON.parse((await run(["check", app.origin, "--format", "json"])).stdout) as { blocking: number; findings: Array<{ page: string }> };
    assert.equal(json.blocking, 1);
    assert.equal(json.findings[0]!.page, "/");
    const sarif = JSON.parse((await run(["check", app.origin, "--format", "sarif"])).stdout) as { runs: Array<{ results: unknown[] }> };
    assert.ok(sarif.runs[0]!.results.length >= 1);
  } finally {
    await app.close();
  }
  const fixed = await startDemoServer("fixed");
  try {
    assert.equal((await run(["check", fixed.origin])).code, 0);
  } finally {
    await fixed.close();
  }
  const twins = await withTempDirConfig(async (config) => run(["check", "--config", config, "--as", "free,plus"]));
  assert.equal(twins.code, 2, "two accounts that see the same pages were not compared");
  assert.equal((await run(["check", "--as", "free,free", "3000"])).code, 2);
  assert.equal((await run(["check", "--pages", "0", "3000"])).code, 2);
  assert.equal((await run(["login"])).code, 2);
  assert.match((await run(["login", "../x"])).stderr, /needs a name/);
});
