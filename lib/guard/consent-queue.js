/**
 * Plugin-owned pending-consent queue. A live ticket suspends exactly its own
 * call until settlement, cancellation or expiry. A restart invalidates it.
 */
import { randomUUID } from "node:crypto";
import { CONSENT_TIMED_OUT, timedOutAbort } from "./consent.js";

export const CONSENT_TTL_MS = 10 * 60 * 1000;
const SHELLS = [["pwsh", /\b(pwsh|powershell)\b/i], ["fish", /\bfish\b/i], ["zsh", /\bzsh\b/i], ["bash", /\bbash\b/i], ["cmd", /\bcmd(\.exe)?\b/i]];

/** Shell dialect hint for highlighting; tool name wins, command is a fallback. */
export function detectShell(tool, command) {
  const text = `${tool ?? ""} ${command ?? ""}`;
  if (tool === "pwsh" || tool === "powershell") return "pwsh";
  if (tool === "bash") return "bash";
  if (tool === "shell") {
    for (const [name, pattern] of SHELLS) if (pattern.test(String(command ?? ""))) return name;
    return "sh";
  }
  for (const [name, pattern] of SHELLS) if (pattern.test(text)) return name;
  return undefined;
}

/** A short, human title: the command's first line, else the tool plus key args. */
export function summarizeCall(tool, args) {
  const command = typeof args?.command === "string" ? args.command.trim() : "";
  if (command.length > 0) return command.split("\n")[0].slice(0, 120);
  const key = ["file_path", "path", "url", "agent", "name"].find((field) => typeof args?.[field] === "string");
  if (key !== undefined) return `${tool}: ${String(args[key]).slice(0, 100)}`;
  return tool;
}
export const CONSENT_ACTIONS = Object.freeze(["approve", "reject", "always", "return"]);

export function createConsentQueue({ ttlMs = CONSENT_TTL_MS, now = () => Date.now(), monotonicNow = () => performance.now(), limit = 100 } = {}) {
  const pending = new Map();
  const waiters = new Map();
  const decided = new Map();
  let disposed = false;
  let seq = 0;
  const visibleTo = (entry, viewer) => viewer === undefined || entry.sessionId === viewer || entry.rootSessionId === viewer;
  const close = (id, result) => {
    pending.delete(id);
    const waiter = waiters.get(id);
    if (!waiter) return;
    waiters.delete(id);
    clearTimeout(waiter.timer);
    waiter.signal?.removeEventListener("abort", waiter.abort);
    waiter.resolve(result);
  };
  const prune = () => {
    for (const [id, entry] of pending) {
      const waiter = waiters.get(id);
      if (waiter?.signal?.aborted) waiter.abort();
      else if (waiter && monotonicNow() >= waiter.deadline) close(id, { status: CONSENT_TIMED_OUT });
      else if (!waiter && now() > entry.expiresAt) pending.delete(id);
    }
  };
  const pruneDecided = () => {
    for (const [id, record] of decided) if (now() - record.at > ttlMs) decided.delete(id);
    while (decided.size > limit) decided.delete(decided.keys().next().value);
  };
  const cancelPending = () => { for (const id of pending.keys()) close(id, { status: "cancelled" }); };

  const projectEntry = ({ sessionId, rootSessionId, requesterName, tool, signature, label, reason, argsPreview, summary, explanation, modelAssessment, environment, shell, code, codeKind }, { id, createdAt, expiresAt }) => ({
    id, sessionId, tool, signature,
    ...(typeof rootSessionId === "string" && rootSessionId && rootSessionId !== sessionId ? { rootSessionId } : {}),
    ...(typeof requesterName === "string" && requesterName.trim() ? { requesterName: requesterName.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, 180) } : {}),
    label: typeof label === "string" ? label.slice(0, 200) : tool,
    reason: typeof reason === "string" ? reason.slice(0, 120) : "unknown",
    argsPreview: typeof argsPreview === "string" ? argsPreview.slice(0, 400) : "",
    summary: typeof summary === "string" && summary ? summary.slice(0, 160) : tool,
    ...(typeof explanation === "string" && explanation ? { explanation: explanation.slice(0, 400) } : {}),
    ...(modelAssessment && typeof modelAssessment === "object" && JSON.stringify(modelAssessment).length <= 2048 ? { modelAssessment } : {}),
    ...(environment && typeof environment === "object" ? { environment } : {}),
    ...(typeof shell === "string" ? { shell } : {}),
    ...(typeof code === "string" && code ? { code: code.slice(0, 2000), codeKind: codeKind === "json" ? "json" : "command", ...(code.length > 2000 ? { codeTruncated: true } : {}) } : {}),
    createdAt, expiresAt,
  });

  const settle = (id, action, feedback, viewer, liveOnly) => {
    prune();
    const entry = pending.get(id);
    if (!entry || !visibleTo(entry, viewer) || (liveOnly && !waiters.has(id))
      || !CONSENT_ACTIONS.includes(action) || (entry.rootSessionId && action === "always")
      || (feedback !== undefined && typeof feedback !== "string")) return undefined;
    const text = feedback?.trim() ? feedback : undefined;
    if (action === "return" && text === undefined) return undefined;
    decided.set(id, { action, at: now() });
    pruneDecided();
    close(id, { status: "decided", action, ...(text === undefined ? {} : { feedback: text }) });
    return { ...entry, action };
  };

  return {
    add(input) {
      prune();
      if (disposed || !input.sessionId || !input.signature || input.rootSessionId) return undefined;
      const duplicate = [...pending.values()].find((entry) => !waiters.has(entry.id) && entry.sessionId === input.sessionId && entry.signature === input.signature);
      if (duplicate !== undefined) return duplicate;
      if (pending.size >= limit) return undefined;
      seq += 1;
      const createdAt = now();
      const entry = projectEntry(input, { id: `c${seq.toString(36)}${createdAt.toString(36)}`, createdAt, expiresAt: createdAt + ttlMs });
      pending.set(entry.id, entry);
      return entry;
    },
    open(input, { signal, timeoutMs }) {
      prune();
      if (disposed || !input.sessionId || !input.signature || pending.size >= limit) return undefined;
      const duration = Math.min(ttlMs, timeoutMs);
      if (!Number.isFinite(duration) || duration <= 0 || signal?.aborted) return undefined;
      const createdAt = now();
      const id = randomUUID();
      const deadline = monotonicNow() + duration;
      const entry = projectEntry(input, { id, createdAt, expiresAt: createdAt + duration });
      let resolve;
      const settled = new Promise((done) => { resolve = done; });
      const abort = () => close(id, { status: timedOutAbort(signal) ? CONSENT_TIMED_OUT : "cancelled" });
      const timer = setTimeout(() => close(id, { status: CONSENT_TIMED_OUT }), duration);
      pending.set(id, entry);
      waiters.set(id, { resolve, signal, abort, timer, deadline });
      signal?.addEventListener("abort", abort, { once: true });
      return { ...entry, settled, remainingMs: () => Math.max(0, deadline - monotonicNow()) };
    },
    list(sessionId) {
      prune();
      return [...pending.values()].filter((entry) => visibleTo(entry, sessionId)).map(({ signature, createdAt, ...publicEntry }) => publicEntry);
    },
    listLive(sessionId) {
      return this.list(sessionId).filter(({ id }) => waiters.has(id));
    },
    take(id, action, feedback) { return settle(id, action, feedback, undefined, false); },
    /** Only the authenticated panel may select an unscoped (global) live ticket. */
    decideFromPanel(viewer, id, action, feedback) { return settle(id, action, feedback, viewer, true); },
    decision(id) {
      pruneDecided();
      return decided.get(id)?.action;
    },
    size() { prune(); return pending.size; },
    cancelPending,
    dispose() {
      disposed = true;
      cancelPending();
    },
  };
}
