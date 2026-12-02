/** Identified messages for the host's next-step agent inbox. */
const newId = (kind) => `decision-engine:${kind}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;

export function buildConsentNotice(request, { hasAskUserTool, panelAcknowledged } = {}) {
  const head = `[decision-engine-consent] This call did not run; it is queued for approval in the Approvals tab (id ${request?.id ?? "unknown"}).`;
  const lines = panelAcknowledged === true
    ? ["[decision-engine-consent] The survey is closed. If the user approved in the Approvals tab, retry the denied call once with unchanged arguments. The survey alone did not authorize it."]
    : hasAskUserTool === true
    ? [
        head,
        "Use ask_user_question now: ask the user to approve in the Approvals tab, then choose Approved in panel or Cancel. Wait for the answer.",
        "After Approved in panel, retry once with unchanged arguments. On Cancel, stop. The survey is not approval; never self-approve or bypass.",
      ]
    : [
        head,
        "Tell the user to approve it in the Approvals tab and let you know. Stop and wait; after panel approval, retry once with unchanged arguments. Never self-approve or bypass.",
      ];
  const text = lines.join("\n");
  return {
    id: newId("consent"),
    role: "user",
    content: [{ type: "text", text }],
    source: { kind: "decision-engine-consent", form: "notice", summary: text.slice(0, 120) },
  };
}

export function buildConfirmNotice(request) {
  const text = [
    `[decision-engine-consent] ${request?.tool ?? "This tool"} refused a write because it requires explicit confirmation (CONFIRM_REQUIRED).`,
    "Only if the user explicitly authorized the exact effect, retry the same call once with confirm: true. Otherwise stop and ask.",
    "Do not retry the same arguments without confirm, and never auto-confirm unrelated writes.",
  ].join("\n");
  return {
    id: newId("confirm"),
    role: "user",
    content: [{ type: "text", text }],
    source: { kind: "decision-engine-confirm", form: "notice", summary: text.slice(0, 120) },
  };
}

/** Queue context without waking an idle agent or writing a fake user event. */
export function createGuardNoticeDelivery({ logger, diagnostics }) {
  const deliver = (agent, kind, request, build) => {
    const meta = { ts: new Date().toISOString(), sessionId: agent?.session?.id, tool: request?.tool, requestId: request?.id };
    try {
      if (typeof agent?.inject !== "function") throw new Error("agent.inject unavailable");
      agent.inject(build());
    } catch {
      // Avoid logging host exception text: an inbox error can quote its input.
      const reason = typeof agent?.inject !== "function" ? "inject-unavailable" : "inject-rejected";
      logger?.warn?.(`dsh-decision-engine: ${kind} not queued (${reason})`);
      diagnostics?.({ ...meta, event: `${kind}-inject-failed`, reason });
      return false;
    }
    // Queued is not proof the agent has consumed the message.
    diagnostics?.({ ...meta, event: `${kind}-queued` });
    return true;
  };
  return {
    notifyConsent: (agent, request, options) => deliver(agent, "notice", request, () => buildConsentNotice(request, options)),
    notifyConfirmRequired: (agent, request) => deliver(agent, "confirm-notice", request, () => buildConfirmNotice(request)),
  };
}
