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
  return decided ? "acknowledged" : "unavailable";
}

/** The HTTP panel selects a view; only the ticket's original caller receives a grant. */
export function createConsentPanelRoute({ queue, allowlist, reloadConfig, enabled }) {
  const json = (body, status = 200) => Response.json(body, { status });
  return {
    path: "/api/decision-engine/consent",
    methods: ["GET", "POST"],
    requestBody: "buffered",
    async fetch(request) {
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
      const decided = await queue.decideFromPanel(viewerSessionId, body?.id, body?.action, async (ticket) => {
        // The signature is the exact tool + args (+ verified cwd for shell). Never derive it from panel data.
        return (await allowlist.add({
          sessionId: ticket.sessionId,
          signature: ticket.signature,
          tool: ticket.tool,
          label: ticket.label,
          oneShot: body.action === "approve",
        })) !== undefined;
      });
      if (decided === undefined) return json({ error: "unknown request or action" }, 404);
      return json({ ok: true, id: decided.id, action: decided.action });
    },
  };
}
