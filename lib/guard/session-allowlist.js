/**
 * Session-scoped allowlist created by the user through the consent card
 * ("always allow in this session").
 *
 * Keys are the tool plus a normalized signature of the *actual* arguments, so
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
const SHELL_TOOLS = new Set(["bash", "pwsh", "shell"]);

const normalize = (value) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

/** Tool + the callable payload, normalized. Never includes session/context. */
export function allowlistSignature(exec) {
  const tool = typeof exec?.name === "string" ? exec.name : "";
  if (!tool) return null;
  const args = exec.arguments ?? {};
  let payload;
  if (SHELL_TOOLS.has(tool) && typeof args.command === "string") payload = `command:${normalize(args.command)}`;
  else {
    try {
      payload = `args:${createHash("sha256").update(JSON.stringify(args)).digest("hex")}`;
    } catch {
      return null;
    }
  }
  return `${tool}\u0000${payload}`;
}

export function createAllowlistStore({ dir, logger, ttlDays = DEFAULT_TTL_DAYS, ttlMs: ttlOverride } = {}) {
  const file = dir === undefined ? null : join(dir, ALLOWLIST_FILE_NAME);
  const ttlMs = Number.isFinite(ttlOverride) && ttlOverride >= 0 ? ttlOverride : Math.max(0.0001, Number(ttlDays) || DEFAULT_TTL_DAYS) * 86400000;
  let entries = [];
  let loaded = false;
  let writing = Promise.resolve();

  const fresh = (entry) => entry.expiresAt !== undefined ? Date.now() < entry.expiresAt : Date.now() - (entry.createdAt ?? 0) < ttlMs;
  async function load() {
    if (loaded || file === null) return;
    loaded = true;
    try {
      const parsed = JSON.parse(await readFile(file, "utf8"));
      if (parsed?.version === ALLOWLIST_VERSION && Array.isArray(parsed.entries)) entries = parsed.entries.filter(fresh);
    } catch { /* absent or unreadable: start empty */ }
  }
  const persist = () => {
    if (file === null) return;
    const snapshot = JSON.stringify({ version: ALLOWLIST_VERSION, entries }, null, 0);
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
    async match(sessionId, exec) {
      await load();
      const signature = allowlistSignature(exec);
      if (!sessionId || signature === null) return undefined;
      const hit = entries.find((entry) => entry.sessionId === sessionId && entry.signature === signature && fresh(entry));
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
    async add({ sessionId, exec, signature, tool, label, oneShot }) {
      await load();
      const resolved = typeof signature === "string" && signature.length > 0 ? signature : allowlistSignature(exec);
      const toolName = typeof tool === "string" && tool ? tool : exec?.name;
      if (!sessionId || typeof resolved !== "string" || resolved.length === 0 || typeof toolName !== "string" || !toolName) return undefined;
      const existing = entries.find((entry) => entry.sessionId === sessionId && entry.signature === resolved);
      if (existing !== undefined) { existing.createdAt = Date.now(); persist(); return existing; }
      const entry = {
        id: `${createHash("sha256").update(`${sessionId}\u0000${resolved}`).digest("hex").slice(0, 16)}`,
        sessionId, signature: resolved, tool: toolName,
        label: normalize(label) || normalize(exec?.arguments?.command).slice(0, 120) || toolName,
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
