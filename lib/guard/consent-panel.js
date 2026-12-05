import { guardService } from "./context.js";
import { CONSENT_EXPIRED, CONSENT_TIMED_OUT, timedOutAbort } from "./consent.js";

/** Stamp the owning root from the exact live caller, never from a tool argument or a browser request. */
export function consentTreeOrigin(ctx, agent) {
  if (!agent?.ctx || typeof agent.id !== "string" || !agent.id || agent.id !== agent.session?.id) return {};
  try {
    const subagents = guardService(ctx, agent, "subagents");
    const root = subagents?.rootOf?.(agent);
    if (!root || root.id === agent.id || typeof root.id !== "string" || !root.id || root.session?.id !== root.id) return {};
    let requesterName;
    try { requesterName = subagents.namesOf?.(agent)?.self; } catch { /* show session id instead */ }
    return { rootSessionId: root.id, requesterName };
  } catch { return {}; }
}

/** Verified subagents have no host questionnaire. The user can settle their live call directly from the root panel. */
export async function waitForChildPanel({ queue, ticket, signal, timeoutMs }) {
  const outcomeOfAbort = () => timedOutAbort(signal) ? CONSENT_TIMED_OUT : "cancelled";
  if (signal?.aborted) return outcomeOfAbort();
  if (typeof queue.waitForDecision !== "function") return "unavailable";
  const remaining = ticket.expiresAt === undefined ? Infinity : ticket.expiresAt - Date.now();
  if (!(remaining > 0)) return CONSENT_EXPIRED;
  const timeout = AbortSignal.timeout(Math.min(timeoutMs, remaining));
  const waitSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const decided = await queue.waitForDecision(ticket.id, waitSignal);
  if (waitSignal.aborted) {
    if (waitSignal.reason === timeout.reason && timeout.aborted) return remaining <= timeoutMs ? CONSENT_EXPIRED : CONSENT_TIMED_OUT;
    return outcomeOfAbort();
  }
  if (!decided && ticket.expiresAt !== undefined && Date.now() >= ticket.expiresAt) return CONSENT_EXPIRED;
  return decided ? "acknowledged" : "unavailable";
}

/**
 * Create the grant for a ticket, remembering whether this call created it.
 *
 * `allowlist.add` returns the existing entry when the same session+signature
 * already had a grant. Withdrawing that entry on a late expiry would remove a
 * grant the operator made earlier, so only a newly created entry is eligible
 * for withdrawal (see `withdrawLateGrant`).
 */
async function createTicketGrant(allowlist, ticket, action, marks) {
  const before = typeof allowlist.list === "function" ? await allowlist.list(ticket.sessionId) : undefined;
  const granted = await allowlist.add({
    sessionId: ticket.sessionId,
    signature: ticket.signature,
    tool: ticket.tool,
    label: ticket.label,
    oneShot: action === "approve",
  });
  marks.granted = granted;
  marks.created = granted !== undefined && Array.isArray(before) && !before.some((entry) => entry.id === granted.id);
  return granted !== undefined;
}

/** Withdraw only the grant this decision created; never an older standing grant. */
async function withdrawLateGrant(allowlist, marks) {
  if (marks.granted === undefined || marks.created !== true) return;
  try { await allowlist.remove?.(marks.granted.id); } catch { /* best effort */ }
}

/** The HTTP panel selects a view; only the ticket's original caller receives a grant. */
export function createConsentPanelRoute({ connection, queue, allowlist, reloadConfig, enabled }) {
  const json = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  return {
    path: "/api/decision-engine/consent",
    methods: ["GET", "POST"],
    requestBody: "buffered",
    async fetch(request) {
      // Exact Fetch routes get only Request, not the admitted Peer. Ask the same
      // Host admission service again, with the untouched request headers. The
      // browser owner can switch views; API owners cannot use this human surface.
      const admission = connection?.admit?.(request);
      const peer = admission?.peer;
      if (!peer || peer.principal?.kind !== "owner" || peer.interactions !== "answer"
          || typeof peer.id !== "string" || peer.id !== connection.browserPeer?.id) {
        return json({ error: "browser interaction required" }, admission?.rejection === 401 ? 401 : 403);
      }
      const viewerSessionId = new URL(request.url).searchParams.get("sessionId");
      if (!viewerSessionId?.trim()) return json({ error: "sessionId is required" }, 400);
      await reloadConfig();
      const queueEnabled = enabled();
      if (request.method === "GET") {
        return json({ enabled: queueEnabled, pending: queueEnabled ? queue.list(viewerSessionId) : [] });
      }
      if (!queueEnabled) return json({ error: "approval queue is disabled" }, 409);
      let body;
      try { body = await request.json(); } catch { return json({ error: "invalid json" }, 400); }
      const marks = {};
      const decided = await queue.decideFromPanel(viewerSessionId, body?.id, body?.action, (ticket) =>
        // The signature is the exact tool + args (+ verified cwd for shell). Never derive it from panel data.
        createTicketGrant(allowlist, ticket, body.action, marks));
      if (decided === undefined) return json({ error: "unknown request or action" }, 404);
      if (decided.expired === true) {
        // The ticket expired while the grant was being written. Withdraw the
        // grant this decision created so a later retry cannot ride an approval
        // the panel reported as too late.
        await withdrawLateGrant(allowlist, marks);
        return json({ error: "ticket expired" }, 410);
      }
      return json({ ok: true, id: decided.id, action: decided.action });
    },
  };
}

/**
 * The global approvals inbox: every pending ticket, whichever session it came
 * from.
 *
 * This is the only surface that may SEE and SETTLE another session's ticket,
 * and it is deliberately narrower than it looks: the caller must be the same
 * admitted owner browser the in-session panel requires, the decision binds to
 * the ticket's original session / signature / live execution (see
 * `decideFromInbox`), and the source of the decision is written to diagnostics
 * so a cross-session approval stays attributable. Browsing data stays
 * read-only: GET returns the public projection only.
 */
export function createApprovalsInboxRoute({ connection, queue, allowlist, reloadConfig, enabled, diagnostics }) {
  const json = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  return {
    path: "/api/decision-engine/approvals",
    methods: ["GET", "POST"],
    requestBody: "buffered",
    async fetch(request) {
      const admission = connection?.admit?.(request);
      const peer = admission?.peer;
      if (!peer || peer.principal?.kind !== "owner" || peer.interactions !== "answer"
          || typeof peer.id !== "string" || peer.id !== connection.browserPeer?.id) {
        return json({ error: "browser interaction required" }, admission?.rejection === 401 ? 401 : 403);
      }
      await reloadConfig();
      const queueEnabled = enabled();
      if (request.method === "GET") {
        return json({ enabled: queueEnabled, pending: queueEnabled && typeof queue?.listAll === "function" ? queue.listAll() : [] });
      }
      if (!queueEnabled) return json({ error: "approval queue is disabled" }, 409);
      if (typeof queue?.decideFromInbox !== "function") return json({ error: "approval inbox unavailable" }, 503);
      let body;
      try { body = await request.json(); } catch { return json({ error: "invalid json" }, 400); }
      const marks = {};
      const decided = await queue.decideFromInbox(body?.id, body?.action, (ticket) =>
        // Same grant rule as the in-session panel: the signature comes from the
        // ticket, never from request data, and a child ticket never gets here.
        createTicketGrant(allowlist, ticket, body.action, marks));
      if (decided === undefined) return json({ error: "unknown request or action" }, 404);
      if (decided.expired === true) {
        await withdrawLateGrant(allowlist, marks);
        return json({ error: "ticket expired" }, 410);
      }
      try {
        diagnostics?.({
          ts: new Date().toISOString(), event: "inbox-decision", ticket: decided.id, action: decided.action,
          sessionId: decided.sessionId, ...(decided.rootSessionId ? { rootSessionId: decided.rootSessionId } : {}),
        });
      } catch { /* diagnostics are best effort */ }
      return json({ ok: true, id: decided.id, action: decided.action });
    },
  };
}
