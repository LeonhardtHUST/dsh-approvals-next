/**
 * Plugin-owned pending-consent queue.
 *
 * The host cancels any user-questions request that hangs off a tool call which
 * is already dead (observed: `ask-aborted` within a second under
 * `approval=never`). So the plugin keeps its own queue instead: the guard
 * refuses the call with a structured reason and a next step, the operator
 * answers in the plugin's own panel, and the retry of the identical call is
 * authorized by the recorded decision. In-memory only — a restart drops
 * unanswered requests, which is the safe direction.
 */
export const CONSENT_TTL_MS = 10 * 60 * 1000;
export const CONSENT_ACTIONS = ["approve", "reject", "always"];

export function createConsentQueue({ ttlMs = CONSENT_TTL_MS, now = () => Date.now(), limit = 100 } = {}) {
  const pending = new Map();
  let seq = 0;
  const fresh = (entry) => now() - entry.createdAt <= ttlMs;
  const prune = () => { for (const [id, entry] of pending) if (!fresh(entry)) pending.delete(id); };

  return {
    add({ sessionId, tool, signature, label, reason, argsPreview }) {
      prune();
      if (!sessionId || !signature) return undefined;
      const duplicate = [...pending.values()].find((entry) => entry.sessionId === sessionId && entry.signature === signature);
      if (duplicate !== undefined) return duplicate;
      seq += 1;
      const entry = {
        id: `c${seq.toString(36)}${now().toString(36)}`,
        sessionId, tool, signature,
        label: typeof label === "string" ? label.slice(0, 200) : tool,
        reason: typeof reason === "string" ? reason.slice(0, 120) : "unknown",
        argsPreview: typeof argsPreview === "string" ? argsPreview.slice(0, 400) : "",
        createdAt: now(),
        expiresAt: now() + ttlMs,
      };
      pending.set(entry.id, entry);
      while (pending.size > limit) pending.delete(pending.keys().next().value);
      return entry;
    },
    list(sessionId) {
      prune();
      const items = [...pending.values()].filter((entry) => sessionId === undefined || entry.sessionId === sessionId);
      return items.map(({ id, sessionId: s, tool, label, reason, argsPreview, expiresAt }) => ({ id, sessionId: s, tool, label, reason, argsPreview, expiresAt }));
    },
    take(id, action) {
      prune();
      const entry = pending.get(id);
      if (entry === undefined) return undefined;
      if (!CONSENT_ACTIONS.includes(action)) return undefined;
      pending.delete(id);
      return { ...entry, action };
    },
    size() { prune(); return pending.size; },
  };
}
