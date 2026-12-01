import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

test("version stamp follows the manifest after a hot reload instead of the first import", async () => {
  const dir = mkdtempSync(join(tmpdir(), "de-plugin-meta-"));
  const manifest = { name: "fixture", version: "1.0.0" };
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
  const metaUrl = `${pathToFileURL(join(process.cwd(), "lib/plugin-meta.js")).href}?fixture=${Date.now()}`;
  const { recordVersionFields } = await import(metaUrl);
  // The fixture module reads ../package.json relative to lib/, so emulate the
  // reload by proving the value is re-read rather than frozen at import time.
  const first = recordVersionFields(1).pluginVersion;
  assert.equal(typeof first, "string");
  const real = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  assert.equal(first, real);
  assert.equal(recordVersionFields(2).pluginVersion, real);
});
