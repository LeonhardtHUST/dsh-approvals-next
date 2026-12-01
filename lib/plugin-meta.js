import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MANIFEST_URL = new URL("../package.json", import.meta.url);
// Hot plugin reloads re-import index.js but the host keeps this module cached, so
// a module-level constant would keep stamping the pre-reload version forever.
// Memoize by mtime instead: the manifest changes exactly when the build changes.
let cached = { mtimeMs: -1, version: "unknown" };

function manifestMtime() {
  try {
    return statSync(fileURLToPath(MANIFEST_URL)).mtimeMs;
  } catch {
    return -1;
  }
}

export function pluginVersion() {
  const mtimeMs = manifestMtime();
  if (mtimeMs !== cached.mtimeMs) {
    cached = { mtimeMs, version: "unknown" };
    try {
      const manifest = JSON.parse(readFileSync(MANIFEST_URL, "utf8"));
      if (typeof manifest.version === "string" && manifest.version.trim().length > 0) cached.version = manifest.version.trim();
    } catch {
      /* unreadable manifest stays unknown */
    }
  }
  return cached.version;
}

export const PLUGIN_VERSION = pluginVersion();

export function recordVersionFields(schemaVersion) {
  return { pluginVersion: pluginVersion(), schemaVersion };
}
