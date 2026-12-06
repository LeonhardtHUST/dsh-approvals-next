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

/**
 * 决定没有落到票上时的回答。
 *
 * 过期票已被移出队列，只能查到「没有」；若就此答 404 `unknown request or action`
 * （那是「已结算」的固定错误体，Notifier 客户端据此判定别人已处理），会把
 * 「你来晚了」误报成「已经批过」。所以先问队列这张票是不是过期，能答 410。
 */
function lateOrMissing(json, queue, id, viewer) {
  return queue?.expiredAt?.(id, viewer) === undefined
    ? json({ error: "unknown request or action" }, 404)
    : json({ error: "ticket expired" }, 410);
}

/**
 * The browser owner can use a scoped session view or Notifier's global view.
 *
 * The decision is recorded against the ticket and nothing else: the suspended
 * call is authorized by its own token-bound grant once it observes the
 * settlement, so the panel never writes a signature-scoped grant that a later
 * retry could ride.
 */
export function createConsentPanelRoute({ connection, queue, reloadConfig, enabled }) {
  const json = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  // Exact Fetch routes get a Request, not the Peer. Reuse Host admission;
  // API owners (including interactions=answer) cannot use this human surface.
  const denied = (request) => {
    const status = ownerBrowserDenial(connection, request);
    return status === undefined ? undefined : json({ error: "browser interaction required" }, status);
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
      const decided = await queue.decideFromPanel(viewer, body?.id, body?.action, body?.feedback);
      if (!decided) return lateOrMissing(json, queue, body?.id, viewer);
      if (decided.expired === true) return json({ error: "ticket expired" }, 410);
      return json({ ok: true, id: decided.id, action: decided.action });
    },
  };
}

/**
 * 本插件「人」面共用的准入：owner 浏览器、能应答交互、且就是当前挂着的那个浏览器 peer。
 *
 * API owner（`interactions` 不是 `answer`）拿不到这些通道。放行规则决定哪些工具
 * 签名免审，属能改变授权结果的写面，不能让脚本主体静默列举或删除。
 *
 * 返回 HTTP 状态码，通过时返回 undefined。
 */
export function ownerBrowserDenial(connection, request) {
  const admission = connection?.admit?.(request);
  const peer = admission?.peer;
  if (!peer || peer.principal?.kind !== "owner" || peer.interactions !== "answer"
      || typeof peer.id !== "string" || peer.id !== connection.browserPeer?.id) {
    return admission?.rejection === 401 ? 401 : 403;
  }
  return undefined;
}

/**
 * 会话放行规则的管理面（列举 / 按条删除 / 清空整个会话）。
 *
 * 跨会话列举是有意的：与 `/approvals` 一样，这是**人**的管理视图，边界是上面的
 * owner 浏览器准入，而不是按会话裁剪。删除会直接改变哪些调用免审，因此与列举同权限。
 */
export function createAllowlistRoute({ connection, allowlist, reloadConfig, enabled }) {
  const json = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  return {
    path: "/api/decision-engine/allowlist",
    methods: ["GET", "DELETE"],
    requestBody: "buffered",
    async fetch(request) {
      const denial = ownerBrowserDenial(connection, request);
      if (denial !== undefined) return json({ error: "browser interaction required" }, denial);
      await reloadConfig();
      if (request.method === "GET") {
        const sessionId = new URL(request.url).searchParams.get("sessionId") ?? undefined;
        return json({ enabled: enabled(), entries: await allowlist.list(sessionId) });
      }
      if (request.method === "DELETE") {
        const url = new URL(request.url);
        const id = url.searchParams.get("id");
        const sessionId = url.searchParams.get("sessionId");
        if (id) return json({ removed: await allowlist.remove(id) });
        if (sessionId) return json({ removed: await allowlist.clearSession(sessionId) });
        return json({ error: "id or sessionId required" }, 400);
      }
      return json({ error: "method not allowed" }, 405);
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
export function createApprovalsInboxRoute({ connection, queue, reloadConfig, enabled, diagnostics }) {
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
      // The ticket's own signature and live execution are the authorization
      // target; request data only chooses the ticket and the action.
      const decided = await queue.decideFromInbox(body?.id, body?.action, body?.feedback);
      if (decided === undefined) return lateOrMissing(json, queue, body?.id);
      if (decided.expired === true) return json({ error: "ticket expired" }, 410);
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
