import { guardService } from "./context.js";
import { CONSENT_ACTIONS } from "./consent-queue.js";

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

/** The browser owner can use a scoped session view or Notifier's global view. */
export function createConsentPanelRoute({ connection, queue, reloadConfig, enabled }) {
  const json = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  const denied = (request) => {
    // Exact Fetch routes get a Request, not the Peer. Reuse Host admission;
    // API owners (including interactions=answer) cannot use this human surface.
    const admission = connection?.admit?.(request);
    const peer = admission?.peer;
    return !peer || peer.principal?.kind !== "owner" || peer.interactions !== "answer"
      || typeof peer.id !== "string" || peer.id !== connection.browserPeer?.id
      ? json({ error: "browser interaction required" }, admission?.rejection === 401 ? 401 : 403)
      : undefined;
  };
  return {
    path: "/api/decision-engine/consent",
    methods: ["GET", "POST"],
    requestBody: "buffered",
    async fetch(request) {
      const denial = denied(request);
      if (denial) return denial;
      const viewer = new URL(request.url).searchParams.get("sessionId") ?? undefined;
      if (viewer !== undefined && !viewer.trim()) return json({ error: "invalid sessionId" }, 400);
      await reloadConfig();
      const queueEnabled = enabled();
      if (!queueEnabled) queue.cancelPending();
      if (request.method === "GET") {
        return json({ enabled: queueEnabled, actions: queueEnabled ? CONSENT_ACTIONS : [], pending: queueEnabled ? queue.listLive(viewer) : [] });
      }
      if (!queueEnabled) return json({ error: "approval queue is disabled" }, 409);
      let body;
      try { body = await request.json(); } catch { return json({ error: "invalid json" }, 400); }
      const lateDenial = denied(request);
      if (lateDenial) return lateDenial;
      if (!enabled()) { queue.cancelPending(); return json({ error: "approval queue is disabled" }, 409); }
      const decided = queue.decideFromPanel(viewer, body?.id, body?.action, body?.feedback);
      if (!decided) return json({ error: "unknown request or action" }, 404);
      return json({ ok: true, id: decided.id, action: decided.action });
    },
  };
}
