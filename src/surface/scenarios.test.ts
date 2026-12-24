import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { DEFAULT_GATE, isBlocking } from "../report/index.ts";
import { launchDriver, type SurfaceDriver } from "./driver.ts";
import { runSurface, type SurfaceResult } from "./run.ts";
import { SCENARIOS, type Scenario, serveScenario } from "./scenarios.ts";

async function browser(): Promise<SurfaceDriver | string> {
  try {
    return await launchDriver();
  } catch (error) {
    // GitHub-hosted runners ship Chrome, so this must not skip there.
    if (process.env.CI !== undefined) throw error;
    return error instanceof Error ? error.message : String(error);
  }
}

const checkAs = (origin: string, tiers: string[], driver: SurfaceDriver): Promise<SurfaceResult> =>
  runSurface({ baseUrl: origin, tiers, identities: { visitor: {}, free: {}, pro: { headers: { "x-plan": "pro" } } }, pages: [{ path: "/" }] }, { driver });

test("every app that leaks is found by name, and none of the look-alikes is accused", { timeout: 600_000 }, async (t) => {
  const driver = await browser();
  if (typeof driver === "string") return t.skip(driver);
  const wrong: string[] = [];
  const judge = async (scenario: Scenario): Promise<void> => {
    const app = await serveScenario(scenario);
    try {
      for (const tiers of [["free", "pro"], ["visitor"]]) {
        const before = app.hits();
        const result = await checkAs(app.origin, tiers, driver);
        const blocking = result.findings.filter((finding) => isBlocking(finding, DEFAULT_GATE));
        const text = JSON.stringify(blocking);
        const expected = scenario.truth === "leak" && (tiers.length > 1 || scenario.alone === true);
        const how = tiers.join(" and ");
        if (expected && !(scenario.names ?? []).every((name) => text.includes(name))) wrong.push(`${scenario.name} (${how}): missed; found ${text}`);
        if (!expected && blocking.length > 0) wrong.push(`${scenario.name} (${how}): accused; ${blocking.map((finding) => finding.message).join(" | ")}`);
        // Polling apps aside, every API call is made once per account however many experiments follow.
        const calls = Object.keys(scenario.api ?? {}).length * tiers.length;
        if (!scenario.name.startsWith("polling") && app.hits() - before > calls) wrong.push(`${scenario.name} (${how}): ${app.hits() - before} API calls for ${calls}`);
      }
    } finally {
      await app.close();
    }
  };
  try {
    const queue = [...SCENARIOS];
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) await judge(next);
    }));
  } finally {
    await driver.close();
  }
  assert.deepEqual(wrong, []);
});

test("experiments never write, and credentials reach the audited origin only", { timeout: 120_000 }, async (t) => {
  const driver = await browser();
  if (typeof driver === "string") return t.skip(driver);
  let writes = 0;
  const elsewhere: Array<string | undefined> = [];
  const listen = async (handler: Parameters<typeof createServer>[1]) => {
    const server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  };
  const other = await listen((request, response) => {
    elsewhere.push(request.headers["x-plan"] as string | undefined);
    response.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" });
    response.end('{"visitors_today":412}');
  });
  const app = await listen((request, response) => {
    if (request.method === "POST") writes += 1;
    const pro = request.headers["x-plan"] === "pro";
    if (request.url === "/") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(`<h1>Notes</h1><p id="p"></p><a href="/logout">Out</a><a href="/bye">Log out</a><a href="/next">Next</a><script>(async () => {
        await fetch("/api/visit", { method: "POST" });
        fetch(${JSON.stringify(other.origin)}).catch(() => 0);
        const note = await (await fetch("/api/note")).json();
        document.getElementById("p").textContent = note.pro ? note.text : "Upgrade to Pro";
      })()</script>`);
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(request.url === "/api/note" ? { pro, text: "The last line does\u001b[2J the selling." } : { ok: true }));
  });
  try {
    const result = await runSurface({ baseUrl: app.origin, tiers: ["free", "pro"], identities: { free: {}, pro: { headers: { "x-plan": "pro" } } }, pages: [{ path: "/" }] }, { driver, maxPages: 1 });
    assert.deepEqual(result.findings.map((finding) => finding.evidence[0]?.kind === "response" && finding.evidence[0].endpoint), ["GET /api/note"]);
    assert.ok(!JSON.stringify(result.findings).includes("\\u001b"), "an app cannot write escape codes to the terminal");
    assert.ok(result.replays >= 3);
    assert.equal(writes, 2, "one write per account, none from the replays");
    assert.deepEqual([...new Set(elsewhere)], [undefined], "the plan header never leaves the audited origin");
    const crawled = await runSurface({ baseUrl: app.origin, tiers: ["visitor"], identities: { visitor: {} }, pages: [{ path: "/" }] }, { driver, maxPages: 5 });
    assert.deepEqual(crawled.pages.map((page) => page.path), ["/", "/next"], "sign-out links are not followed, by address or by wording");
  } finally {
    await driver.close();
    app.server.closeAllConnections();
    other.server.closeAllConnections();
    app.server.close();
    other.server.close();
  }
});
