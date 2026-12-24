import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { VERSION } from "./index.ts";

test("VERSION matches package.json so reports and the CLI agree with npm", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  assert.equal(VERSION, pkg.version);
});

test("the docs show the action at the current version", async () => {
  for (const page of ["../docs/how-to/run-in-ci.md", "../docs/reference/cli.md"]) {
    const text = await readFile(new URL(page, import.meta.url), "utf8");
    const shown = [...text.matchAll(/uses: inviy\/evershield@(\S+?)`?$/gm)].map((match) => match[1]);
    assert.ok(shown.length > 0, page);
    for (const version of shown) assert.equal(version, `v${VERSION}`, page);
  }
});
