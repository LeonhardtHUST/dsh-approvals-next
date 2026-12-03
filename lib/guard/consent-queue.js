/**
 * Plugin-owned pending-consent queue.
 *
 * The host cancels any user-questions request that hangs off a tool call which
 * is already dead (observed: `ask-aborted` within a second under
 * `approval=never`). So the plugin keeps its own queue instead: the guard
 * refuses the call with a structured reason and a next step, the operator
 * answers in the plugin's own panel, and the retry of the identical call is
 * authorized by the recorded decision. When the operator answers while the call
 * is still blocked, the guard reads that same decision back and continues the
 * original call instead of telling the model it was denied. In-memory only — a
 * restart drops unanswered requests, which is the safe direction.
 */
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
export const CONSENT_ACTIONS = ["approve", "reject", "always"];

export function createConsentQueue({ ttlMs = CONSENT_TTL_MS, now = () => Date.now(), limit = 100 } = {}) {
  const pending = new Map();
  /**
   * Decisions the operator already made, kept briefly after `take` removes the
   * ticket so the blocked guard can read back *what* was decided. Without this
   * the only observable was "ticket gone", which cannot distinguish a human
   * approval from a rejection — and a guard that guesses either way tells the
   * model the wrong thing.
   */
  const decided = new Map();
  const settling = new Set();
  const waiters = new Map();
  const visibleTo = (entry, viewer) => entry.sessionId === viewer || entry.rootSessionId === viewer;
  const wake = (id, result) => { for (const finish of waiters.get(id) ?? []) finish(result); };
  const forget = (id) => { pending.delete(id); wake(id, false); };
  const record = (entry, action) => {
    pending.delete(entry.id);
    decided.set(entry.id, { action, at: now(), ...(entry.rootSessionId ? { live: entry } : {}) });
    pruneDecided();
    wake(entry.id, true);
    return { ...entry, action };
  };
  let seq = 0;
  const fresh = (entry) => now() < entry.expiresAt && !entry.signal?.aborted;
  const prune = () => { for (const [id, entry] of pending) if (!fresh(entry)) forget(id); };
  const pruneDecided = () => {
    for (const [id, record] of decided) if (now() - record.at > ttlMs) decided.delete(id);
    while (decided.size > limit) decided.delete(decided.keys().next().value);
  };

  return {
    add({ sessionId, rootSessionId, requesterName, execution, signal, timeoutMs, tool, signature, label, reason, argsPreview, summary, explanation, modelAssessment, environment, shell, code, codeKind }) {
      prune();
      const child = rootSessionId && rootSessionId !== sessionId;
      if (!sessionId || !signature || (child && (execution === undefined || signal?.aborted || !(timeoutMs > 0)))) return undefined;
      const duplicate = [...pending.values()].find((entry) => entry.sessionId === sessionId && entry.signature === signature
        && (child ? entry.rootSessionId === rootSessionId && entry.execution === execution : entry.rootSessionId === undefined));
      if (duplicate !== undefined) return duplicate;
      const createdAt = now();
      seq += 1;
      const entry = {
        id: `c${seq.toString(36)}${now().toString(36)}`,
        sessionId, tool, signature,
        ...(child ? { rootSessionId, execution, signal } : {}),
        ...(typeof requesterName === "string" && requesterName.trim() ? { requesterName: requesterName.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, 180) } : {}),
        label: typeof label === "string" ? label.slice(0, 200) : tool,
        reason: typeof reason === "string" ? reason.slice(0, 120) : "unknown",
        argsPreview: typeof argsPreview === "string" ? argsPreview.slice(0, 400) : "",
        summary: typeof summary === "string" && summary ? summary.slice(0, 160) : tool,
        ...(typeof explanation === "string" && explanation ? { explanation: explanation.slice(0, 400) } : {}),
        // Bounded by construction (`buildModelAssessment`); the byte check is a
        // belt-and-braces guard so one entry can never bloat the HTTP payload.
        ...(modelAssessment && typeof modelAssessment === "object" && JSON.stringify(modelAssessment).length <= 2048 ? { modelAssessment } : {}),
        ...(environment && typeof environment === "object" ? { environment } : {}),
        ...(typeof shell === "string" ? { shell } : {}),
        ...(typeof code === "string" && code ? { code: code.slice(0, 2000), codeKind: codeKind === "json" ? "json" : "command", ...(code.length > 2000 ? { codeTruncated: true } : {}) } : {}),
        createdAt,
        expiresAt: createdAt + (child ? Math.min(ttlMs, timeoutMs) : ttlMs),
      };
      pending.set(entry.id, entry);
      while (pending.size > limit) forget(pending.keys().next().value);
      return entry;
    },
    list(sessionId) {
      prune();
      const items = [...pending.values()].filter((entry) => sessionId === undefined || visibleTo(entry, sessionId));
      return items.map(({ id, sessionId: s, rootSessionId, requesterName, tool, label, reason, argsPreview, summary, explanation, modelAssessment, environment, shell, code, codeKind, codeTruncated, expiresAt }) => ({
        id, sessionId: s, rootSessionId, requesterName, tool, label, reason, argsPreview, summary, explanation, modelAssessment, environment, shell, code, codeKind, ...(codeTruncated ? { codeTruncated } : {}), expiresAt,
      }));
    },
    take(id, action) {
      prune();
      const entry = pending.get(id);
      if (entry === undefined || entry.rootSessionId !== undefined || settling.has(id) || !CONSENT_ACTIONS.includes(action)) return undefined;
      return record(entry, action);
    },
    async decideFromPanel(viewer, id, action, grant) {
      prune();
      const entry = pending.get(id);
      if (!viewer || !entry || !visibleTo(entry, viewer) || settling.has(id) || !CONSENT_ACTIONS.includes(action)) return undefined;
      // A child ticket is a decision for a live execution and never creates a session grant.
      if (entry.rootSessionId !== undefined) return action === "always" ? undefined : record(entry, action);
      settling.add(id);
      try {
        // Claim before the await, but don't wake a blocked caller until its grant is available.
        if (action !== "reject" && await grant(entry, action) !== true) return undefined;
        return record(entry, action);
      } finally { settling.delete(id); }
    },
    waitForDecision(id, signal) {
      prune();
      pruneDecided();
      if (signal.aborted) return Promise.resolve(false);
      if (decided.has(id)) return Promise.resolve(true);
      if (!pending.has(id) && !settling.has(id)) return Promise.resolve(false);
      return new Promise((resolve) => {
        const waiting = waiters.get(id) ?? new Set();
        const finish = (decided) => {
          signal.removeEventListener("abort", abort);
          waiting.delete(finish);
          if (waiting.size === 0) waiters.delete(id);
          resolve(decided);
        };
        const abort = () => finish(false);
        waiting.add(finish);
        waiters.set(id, waiting);
        signal.addEventListener("abort", abort, { once: true });
      });
    },
    /** Read and consume a child decision only from the original live execution. */
    consumeChild(id, execution, sessionId, signature) {
      const decision = decided.get(id);
      const live = decision?.live;
      if (!live || live.execution !== execution || live.sessionId !== sessionId || live.signature !== signature || !fresh(live)) return undefined;
      decided.delete(id);
      return decision.action;
    },
    withdrawChild(id, execution) {
      const live = pending.get(id) ?? decided.get(id)?.live;
      if (live?.rootSessionId !== undefined && live.execution === execution) {
        forget(id);
        decided.delete(id);
      }
    },
    /** Legacy own-session decision readback; child decisions require consumeChild. */
    decision(id) {
      pruneDecided();
      const value = decided.get(id);
      return value?.live === undefined ? value?.action : undefined;
    },
    size() { prune(); return pending.size; },
  };
}
