/**
 * Session-scoped allowlist created by the user through the consent card
 * ("always allow in this session").
 *
 * Keys are the tool plus a lossless signature of the *actual* arguments, so
 * the grant is context-independent: later context compaction, re-summaries or a
 * different conversation thread cannot change whether a matching call is
 * allowed. Nothing about the model's reasoning enters the key.
 *
 * It never widens host permissions: a matching call still runs under the host
 * sandbox and the execution guard, and only the exact same signature matches.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const ALLOWLIST_FILE_NAME = "session-allowlist.json";
export const ALLOWLIST_VERSION = 1;
export const MAX_ENTRIES = 2000;
const DEFAULT_TTL_DAYS = 30;
export const isApprovalShell = (name) => name === "bash" || name === "pwsh" || name === "shell";

const normalize = (value) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

/** Never normalize shell text or ignore arguments that can affect execution. */
export function allowlistSignature(exec, executionCwd) {
  const tool = typeof exec?.name === "string" ? exec.name : "";
  if (!tool) return null;
  const args = exec.arguments ?? {};
  const shell = isApprovalShell(tool);
  // The caller must supply the host-verified working directory, not the
  // immutable Session header. The explicit workdir override is in args.
  if (shell && (typeof executionCwd !== "string" || !executionCwd)) return null;
  try {
    const digest = createHash("sha256").update(JSON.stringify(shell ? [executionCwd, args] : args)).digest("hex");
    return `${tool}\u0000${shell ? "shell-v2" : "args"}:${digest}`;
  } catch {
    return null;
  }
}

function canonicalJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return Object.is(value, -0) ? "-0" : JSON.stringify(value);
  if (typeof value !== "object" || Object.getOwnPropertySymbols(value).some((key) => Object.prototype.propertyIsEnumerable.call(value, key))) {
    throw new TypeError("Unsupported approval argument");
  }
  const keys = Object.keys(value);
  const read = (key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) throw new TypeError("Unsupported approval argument");
    return canonicalJson(descriptor.value);
  };
  if (Array.isArray(value)) {
    if (keys.length !== value.length) throw new TypeError("Sparse or extended approval array");
    return `[${keys.map((_, index) => read(String(index))).join(",")}]`;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new TypeError("Unsupported approval object");
  const properties = keys.sort().map((key) => `${JSON.stringify(key)}:${read(key)}`);
  return `{${properties.join(",")}}`;
}

/** Stable standing-rule format. Keep every field, nested array and shell byte. */
export function standingAllowlistSignature(exec, executionCwd) {
  const tool = typeof exec?.name === "string" ? exec.name : "";
  const shell = isApprovalShell(tool);
  if (!tool || (shell && (typeof executionCwd !== "string" || !executionCwd))) return null;
  const args = exec.arguments;
  try {
    const digest = createHash("sha256").update(canonicalJson(shell ? [executionCwd, args] : args)).digest("hex");
    return `${tool}\u0000${shell ? "shell-v3" : "args-v2"}:${digest}`;
  } catch {
    return null;
  }
}

export function createAllowlistStore({ dir, logger, ttlDays = DEFAULT_TTL_DAYS, ttlMs: ttlOverride } = {}) {
  const file = dir === undefined ? null : join(dir, ALLOWLIST_FILE_NAME);
  const ttlMs = Number.isFinite(ttlOverride) && ttlOverride >= 0 ? ttlOverride : Math.max(0.0001, Number(ttlDays) || DEFAULT_TTL_DAYS) * 86400000;
  let entries = [];
  let loading;
  let writing = Promise.resolve();

  const fresh = (entry) => entry != null && (entry.expiresAt !== undefined ? Date.now() < entry.expiresAt : Date.now() - (entry.createdAt ?? 0) < ttlMs);
  function load() {
    if (file === null) return;
    return loading ??= (async () => {
      try {
        const parsed = JSON.parse(await readFile(file, "utf8"));
        if (parsed?.version === ALLOWLIST_VERSION && Array.isArray(parsed.entries)) {
          entries = parsed.entries.filter((entry) => entry?.oneShot !== true && fresh(entry));
        }
      } catch { /* absent or unreadable: start empty */ }
    })();
  }
  const persist = () => {
    if (file === null) return;
    // A crash between consumption and disk flush must not resurrect the grant.
    const snapshot = JSON.stringify({ version: ALLOWLIST_VERSION, entries: entries.filter((entry) => entry.oneShot !== true) }, null, 0);
    writing = writing.then(async () => {
      try {
        await mkdir(dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        await writeFile(tmp, snapshot, { mode: 0o600 });
        await rename(tmp, file);
      } catch (error) {
        logger?.warn?.(`dsh-decision-engine: allowlist write failed (${error instanceof Error ? error.message : String(error)})`);
      }
    }).catch(() => {});
  };

  return {
    async match(sessionId, exec, executionCwd, { standingOnly = false } = {}) {
      if (!sessionId) return undefined;
      const signatures = [allowlistSignature(exec, executionCwd), standingAllowlistSignature(exec, executionCwd)].filter(Boolean);
      if (signatures.length === 0) return undefined;
      await load();
      const hit = entries.find((entry) => entry.sessionId === sessionId && signatures.includes(entry.signature) && fresh(entry)
        && (!standingOnly || entry.oneShot !== true));
      if (hit === undefined) return undefined;
      hit.hits = (hit.hits ?? 0) + 1;
      hit.lastUsedAt = Date.now();
      if (hit.oneShot === true) entries = entries.filter((entry) => entry !== hit);
      persist();
      return hit;
    },
    /**
     * Persist a grant. Either pass the live call (`exec`) so the signature is
     * computed here, or pass the already-computed `signature` (plus `tool`).
     * The plugin panel decides from a queued ticket, where the original
     * arguments are gone: rebuilding `exec` from the signature only works for
     * shell commands, so non-shell tools (MCP, write, …) must add by signature
     * or the grant would never match the call it was meant to authorize.
     */
    async add({ sessionId, exec, executionCwd, signature, tool, label, oneShot }) {
      const sign = oneShot === true ? allowlistSignature : standingAllowlistSignature;
      const resolved = typeof signature === "string" && signature.length > 0 ? signature : sign(exec, executionCwd);
      const toolName = typeof tool === "string" && tool ? tool : exec?.name;
      if (!sessionId || typeof resolved !== "string" || resolved.length === 0 || typeof toolName !== "string" || !toolName) return undefined;
      const resolvedLabel = normalize(label) || normalize(exec?.arguments?.command).slice(0, 120) || toolName;
      await load();
      entries = entries.filter(fresh);
      const existing = entries.find((entry) => entry.sessionId === sessionId && entry.signature === resolved);
      if (existing !== undefined) {
        existing.createdAt = Date.now();
        if (existing.oneShot === true) {
          if (oneShot === true) existing.expiresAt = existing.createdAt + 10 * 60 * 1000;
          else { delete existing.oneShot; delete existing.expiresAt; }
        }
        persist();
        return existing;
      }
      const entry = {
        id: `${createHash("sha256").update(`${sessionId}\u0000${resolved}`).digest("hex").slice(0, 16)}`,
        sessionId, signature: resolved, tool: toolName,
        label: resolvedLabel,
        createdAt: Date.now(), hits: 0,
        // One-shot approvals (panel "approve this call") expire quickly and are
        // consumed on first match, so a click never becomes a standing grant.
        ...(oneShot === true ? { oneShot: true, expiresAt: Date.now() + 10 * 60 * 1000 } : {}),
      };
      entries.push(entry);
      while (entries.length > MAX_ENTRIES) entries.shift();
      persist();
      return entry;
    },
    async list(sessionId) {
      await load();
      entries = entries.filter(fresh);
      return entries.filter((entry) => sessionId === undefined || entry.sessionId === sessionId).map(({ id, sessionId: s, tool, label, createdAt, hits, lastUsedAt }) => ({ id, sessionId: s, tool, label, createdAt, hits, lastUsedAt }));
    },
    async remove(id) {
      await load();
      const before = entries.length;
      entries = entries.filter((entry) => entry.id !== id);
      if (entries.length !== before) persist();
      return entries.length !== before;
    },
    async clearSession(sessionId) {
      await load();
      const before = entries.length;
      entries = entries.filter((entry) => entry.sessionId !== sessionId);
      if (entries.length !== before) persist();
      return before - entries.length;
    },
    async flush() { await writing; },
  };
}
