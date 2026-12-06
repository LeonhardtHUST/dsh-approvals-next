/**
 * Plugin-owned pending-consent queue. A live ticket suspends exactly its own
 * call until settlement, cancellation or expiry. A restart invalidates it.
 *
 * Two settlement channels share this one queue:
 *   - `open()` returns a ticket whose `settled` promise resolves with the
 *     decision `{ status, action, feedback? }`. That is how a suspended call
 *     resumes: the browser panel settles the ticket, the blocked caller wakes
 *     with the operator's exact answer.
 *   - `waitForInboxDecision()` observes a ticket from the global approvals
 *     inbox. It wakes only for an inbox decision, so an in-session panel
 *     decision never changes another surface's waiting semantics.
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
  /** The suspended caller's own settlement channel, created by `open()`. */
  const waiters = new Map();
  /**
   * Independent observers of one ticket. Each names the source it accepts:
   * `"any"` (a decision readback) or `"inbox"` (the global approval inbox,
   * which must wake a call blocked in ANOTHER session). Source-scoped waiters
   * keep an in-session panel decision from releasing a call that is waiting
   * only on the inbox.
   */
  const observers = new Map();
  /**
   * Decisions kept briefly after settlement so the blocked caller can read
   * back *what* was decided. Without this the only observable was "ticket
   * gone", which cannot distinguish an approval from a rejection.
   */
  const decided = new Map();
  const settling = new Set();
  let disposed = false;
  let seq = 0;
  const visibleTo = (entry, viewer) => viewer === undefined || entry.sessionId === viewer || entry.rootSessionId === viewer;
  const fresh = (entry) => now() < entry.expiresAt && !entry.signal?.aborted;

  /** Resolve the suspended caller's own channel; a no-op when nobody opened it. */
  const settleLive = (id, result) => {
    const waiter = waiters.get(id);
    if (!waiter) return;
    waiters.delete(id);
    clearTimeout(waiter.timer);
    waiter.signal?.removeEventListener("abort", waiter.abort);
    waiter.resolve(result);
  };
  /** An inbox observer ignores in-session decisions; it wakes on inbox or removal. */
  const wakeObservers = (id, value, source) => {
    const set = observers.get(id);
    if (!set) return;
    for (const observer of [...set]) {
      if (observer.kind === "inbox" && source !== "inbox" && source !== "forget") continue;
      observer.finish(value);
    }
  };
  /**
   * 刚过期/超时的票据号，短暂保留一小段窗口。
   *
   * 为什么要留：过期票已从 `pending` 移除，路由只看到「查不到」，只能答
   * `404 unknown request or action`；而那正是「已结算」的固定错误体（Notifier
   * 客户端据此判定「别人已处理」）。把「你来晚了」答成「已经批过」会让人以为
   * 这张票被批准了，所以这里留窗口让路由能答 `410 ticket expired`。
   */
  const expiredIds = new Map();
  const pruneExpiredIds = () => {
    // 记录是 { at, sessionId, rootSessionId }：老化必须读 record.at。
    // 直接对记录做算术只会得到 NaN，而 NaN > ttlMs 恒为假——窗口就再也不会
    // 按时间收缩，只剩 limit 兜底。
    for (const [id, record] of expiredIds) if (now() - record.at > ttlMs) expiredIds.delete(id);
    while (expiredIds.size > limit) expiredIds.delete(expiredIds.keys().next().value);
  };
  /** Drop a ticket nobody decided: the caller and every observer learn it is gone. */
  const forget = (id, status = "cancelled") => {
    const entry = pending.get(id);
    pending.delete(id);
    // 只有「过期/超时」要记：取消与主动撤离不是「来晚了」。连同归属一起记，
    // 好让查询时仍受会话隔离约束。
    if (status === CONSENT_TIMED_OUT && entry !== undefined) {
      expiredIds.set(id, { at: now(), sessionId: entry.sessionId, rootSessionId: entry.rootSessionId });
      pruneExpiredIds();
    }
    settleLive(id, { status });
    wakeObservers(id, false, "forget");
  };
  const pruneDecided = () => {
    for (const [id, record] of decided) if (now() - record.at > ttlMs) decided.delete(id);
    while (decided.size > limit) decided.delete(decided.keys().next().value);
  };
  const prune = () => {
    for (const [id, entry] of pending) {
      const waiter = waiters.get(id);
      if (waiter?.signal?.aborted) waiter.abort();
      else if (waiter && monotonicNow() >= waiter.deadline) forget(id, CONSENT_TIMED_OUT);
      else if (!waiter && now() > entry.expiresAt) forget(id, CONSENT_TIMED_OUT);
    }
  };
  const cancelPending = () => { for (const id of [...pending.keys()]) forget(id, "cancelled"); };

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

  /**
   * Public projection for the global inbox: no signature, no live execution
   * handle and no abort signal may cross the HTTP boundary, while the
   * originating session stays visible so each row can be attributed.
   */
  const projectPublic = ({ signature, execution, signal, ...publicEntry }) => publicEntry;

  /** Record a decision, wake the caller and every observer that accepts its source. */
  const record = (entry, action, feedback, source) => {
    pending.delete(entry.id);
    decided.set(entry.id, {
      action, at: now(), source,
      ...(feedback === undefined ? {} : { feedback }),
      ...(entry.rootSessionId === undefined ? {} : { live: entry }),
    });
    pruneDecided();
    settleLive(entry.id, { status: "decided", action, ...(feedback === undefined ? {} : { feedback }) });
    wakeObservers(entry.id, true, source);
    return { ...entry, action };
  };

  const claim = (id, action, viewer, liveOnly) => {
    const entry = pending.get(id);
    if (!entry || !visibleTo(entry, viewer) || settling.has(id) || (liveOnly && !waiters.has(id))
      || !CONSENT_ACTIONS.includes(action) || (entry.rootSessionId && action === "always")) return undefined;
    return entry;
  };
  const feedbackOf = (value) => (value?.trim() ? value : undefined);

  /** Synchronous settlement: the decision needs no asynchronous grant. */
  const settle = (id, action, feedback, viewer, liveOnly, source) => {
    prune();
    const entry = claim(id, action, viewer, liveOnly);
    if (!entry || (feedback !== undefined && typeof feedback !== "string")) return undefined;
    const text = feedbackOf(feedback);
    if (action === "return" && text === undefined) return undefined;
    return record(entry, action, text, source);
  };

  /**
   * Settlement that may need an asynchronous step before it is recorded.
   *
   * `grant` is optional: when supplied it must return `true` before the
   * decision counts, and the ticket is rechecked afterwards. A ticket can
   * expire while that step runs, so "approved" is never recorded for a call
   * that is already past its wait window — the caller is told `expired`
   * instead of showing success for a call that timed out.
   */
  const decide = async (id, action, feedback, viewer, liveOnly, grant, source) => {
    prune();
    const entry = claim(id, action, viewer, liveOnly);
    if (!entry || (feedback !== undefined && typeof feedback !== "string")) return undefined;
    const text = feedbackOf(feedback);
    if (action === "return" && text === undefined) return undefined;
    // A child ticket is a decision for a live execution and never creates a session grant.
    if (entry.rootSessionId !== undefined) {
      if (!fresh(entry)) return { ...entry, action, expired: true };
      return record(entry, action, text, source);
    }
    settling.add(id);
    try {
      if (action !== "reject" && typeof grant === "function" && await grant(entry, action) !== true) return undefined;
      if (!fresh(entry) || !pending.has(id)) return { ...entry, action, expired: true };
      return record(entry, action, text, source);
    } finally { settling.delete(id); }
  };

  /**
   * Wait for a decision. `kind === "inbox"` ignores in-session decisions: a
   * decision made in the ticket's own panel settles the caller through its own
   * channel and must not change what an inbox-only waiter observes.
   */
  const awaitDecision = (id, signal, kind) => {
    prune();
    pruneDecided();
    if (signal?.aborted) return Promise.resolve(false);
    const existing = decided.get(id);
    if (kind !== "inbox") {
      if (existing !== undefined) return Promise.resolve(true);
      if (!pending.has(id) && !settling.has(id)) return Promise.resolve(false);
    } else {
      if (existing?.source === "inbox") return Promise.resolve(true);
      if (existing === undefined && !pending.has(id) && !settling.has(id)) return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      const set = observers.get(id) ?? new Set();
      const observer = {
        kind,
        finish(value) {
          signal?.removeEventListener("abort", abort);
          set.delete(observer);
          if (set.size === 0) observers.delete(id);
          resolve(value);
        },
      };
      const abort = () => observer.finish(false);
      set.add(observer);
      observers.set(id, set);
      signal?.addEventListener("abort", abort, { once: true });
    });
  };

  return {
    add(input) {
      prune();
      if (disposed || !input.sessionId || !input.signature) return undefined;
      const child = input.rootSessionId && input.rootSessionId !== input.sessionId;
      if (child && (input.execution === undefined || input.signal?.aborted || !(input.timeoutMs > 0))) return undefined;
      const duplicate = [...pending.values()].find((entry) => !waiters.has(entry.id) && entry.sessionId === input.sessionId && entry.signature === input.signature
        && (child ? entry.rootSessionId === input.rootSessionId && entry.execution === input.execution : entry.rootSessionId === undefined));
      if (duplicate !== undefined) return duplicate;
      if (pending.size >= limit) return undefined;
      seq += 1;
      const createdAt = now();
      const entry = {
        ...projectEntry(input, { id: `c${seq.toString(36)}${createdAt.toString(36)}`, createdAt, expiresAt: createdAt + (child ? Math.min(ttlMs, input.timeoutMs) : ttlMs) }),
        ...(child ? { rootSessionId: input.rootSessionId, execution: input.execution, signal: input.signal } : {}),
      };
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
      const child = entry.rootSessionId !== undefined;
      let resolve;
      const settled = new Promise((done) => { resolve = done; });
      const abort = () => forget(id, timedOutAbort(signal) ? CONSENT_TIMED_OUT : "cancelled");
      const timer = setTimeout(() => forget(id, CONSENT_TIMED_OUT), duration);
      pending.set(id, { ...entry, ...(child ? { execution: input.execution, signal } : {}) });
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
    /**
     * Every pending ticket, regardless of session.
     *
     * Only the authenticated owner-browser inbox route may expose this: the
     * in-session panel list stays tree-scoped (`list`). Entries carry the
     * originating session id so the inbox can label where each call came from.
     */
    listAll() {
      prune();
      return [...pending.values()].map(projectPublic);
    },
    take(id, action, feedback) { return settle(id, action, feedback, undefined, false, "take"); },
    /** Only the authenticated panel may select an unscoped (global) live ticket. */
    async decideFromPanel(viewer, id, action, grantOrFeedback) {
      const grant = typeof grantOrFeedback === "function" ? grantOrFeedback : undefined;
      return decide(id, action, grant ? undefined : grantOrFeedback, viewer, true, grant, "session");
    },
    /**
     * Decide a ticket from the global approval inbox, without a viewer session.
     *
     * Callers are the owner-browser route only (see consent-panel.js): the
     * decision still binds to the ticket's ORIGINAL session, signature and live
     * execution — accepting it from another session changes the surface, never
     * the authorization target. A child ticket still refuses `always` (it is a
     * single live execution, not a session grant).
     */
    async decideFromInbox(id, action, grantOrFeedback) {
      const grant = typeof grantOrFeedback === "function" ? grantOrFeedback : undefined;
      return decide(id, action, grant ? undefined : grantOrFeedback, undefined, false, grant, "inbox");
    },
    waitForDecision(id, signal) { return awaitDecision(id, signal, "any"); },
    /**
     * Wait only for an INBOX decision. It wakes when the operator settles the
     * ticket from the global approvals inbox, and never for an in-session
     * decision: that keeps the ticket's own panel semantics unchanged.
     */
    waitForInboxDecision(id, signal) { return awaitDecision(id, signal, "inbox"); },
    /** Read and consume a child decision only from the original live execution. */
    consumeChild(id, execution, sessionId, signature) {
      const decision = decided.get(id);
      const live = decision?.live;
      if (!live || live.execution !== execution || live.sessionId !== sessionId || live.signature !== signature || !fresh(live)) return undefined;
      decided.delete(id);
      return decision.action;
    },
    /** Legacy own-session decision readback; child decisions require consumeChild. */
    decision(id) {
      pruneDecided();
      const value = decided.get(id);
      return value?.live === undefined ? value?.action : undefined;
    },
    /**
     * 这张票是不是「已经过期/超时」而不是「从没见过」。
     *
     * 路由用它区分 410（来晚了）与 404（查不到或已结算），避免把未批准的过期票
     * 答成已结算的固定错误体。
     */
    expiredAt(id, viewer) {
      pruneExpiredIds();
      const record = expiredIds.get(id);
      if (record === undefined) return undefined;
      // 会话隔离：只有本来就看得见这张票的 viewer 才配知道「它过期了」，
      // 否则「票存在且已过期」本身成了一条跨会话探测信号。
      return visibleTo(record, viewer) ? record.at : undefined;
    },
    size() { prune(); return pending.size; },
    cancelPending,
    dispose() {
      disposed = true;
      cancelPending();
    },
  };
}
