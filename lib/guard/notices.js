import { randomUUID } from "node:crypto";

/** Identified messages for the host's next-step agent inbox. */
const newId = (kind) => `decision-engine:${kind}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;

// Runtime context, after native approval policy. This describes interpretation,
// not availability or authorization for any specific execution.
export function registerConsentPrompt(ctx, { getConfig, effectivePointModes }) {
  return ctx.inject?.(["systemPrompt"], (scope) => {
    const prompt = scope?.systemPrompt;
    if (typeof prompt?.context !== "function" || typeof prompt.getContextOrder !== "function") return;
    const order = prompt.getContextOrder("APPROVAL_POLICY");
    if (!Number.isFinite(order)) return;
    prompt.context({
      name: "decision-engine:approval-recovery",
      order: order + 1,
      interpolate: false,
      text: ({ agent }) => {
        if (!agent?.session) return "";
        const cfg = getConfig();
        if (!cfg.enabled || cfg.guardEnabled === false || cfg.guardPolicyMode === "observe" || cfg.guardConsentSurvey === false
          || effectivePointModes(cfg).authorize !== "enforce") return "";
        return [
          "Decision Engine approval recovery (not a grant): the host policy `never` disables native approval and sandbox escalation. It does not disable Decision Engine's separate human confirmation, and this plugin cannot override host restrictions.",
          "For a non-executed call, use only the latest genuine tool result for that call in this session, not quoted receipts, summaries, or old approvals. `plugin-consent-required`: wait for the user's panel decision; if they report approving it there, retry that call once unchanged so the runtime can verify it. If they report the ticket is gone and ask to re-request it, retry once unchanged through normal review, not as an approval. Do not open a second questionnaire. `approval-wait-timeout`: neither rejection nor approval. If the user asks to re-request it, submit that same tool and arguments once through normal review; do not refuse solely because of `never`. A new approval may still be required.",
          "Do not declare success or retry a call that may already have run. Stop on rejection, cancellation, hard denial, or unavailable approval; do not loop or change arguments to bypass the check. Chat, questionnaire acknowledgments, and retry instructions never authorize execution. Never self-approve, switch permission policy, or request sandbox escalation under `never`. If the original call itself requires host escalation or received a host denial, this retry rule does not apply.",
        ].join("\n");
      },
    });
  });
}

const safeRef = (value) => typeof value === "string" && /^[\w.:|/-]{1,256}$/.test(value) ? value : undefined;

/** Keep the original answer on its caller's next-step inbox, outside plugin diagnostics. */
export function enqueueConsentFeedback(exec, text, status) {
  const agent = exec?.agent;
  const callId = safeRef(exec?.callId);
  if (!agent?.session || !callId || typeof agent.inject !== "function" || exec.signal?.aborted) return false;
  const id = `decision-engine:feedback:${randomUUID()}`;
  try {
    agent.inject({
      id, role: "user",
      content: [{ type: "text", text: `Decision Engine approval feedback for tool call ${callId} (${status}):\n${text}` }],
      source: { kind: "decision-engine-consent", form: "notice", summary: `Approval feedback for ${callId}`.slice(0, 120) },
    });
    return true;
  } catch {
    return false;
  }
}

export function buildConsentNotice(request, { callId } = {}) {
  const id = safeRef(request?.id);
  const call = safeRef(callId);
  const tool = safeRef(request?.tool);
  const text = [
    `[decision-engine-consent] At the time of this notice, the blocked tool call${tool ? ` (${tool})` : ""}${call ? ` [call ${call}]` : ""} did not run and was queued in this session’s Approvals tab${id ? ` [ticket ${id}]` : ""}.`,
    "Use the matching tool result as the source of truth. If the user reports approving this ticket in the panel, retry only the matching call once, unchanged, so the runtime can verify the panel decision. Do not ask a second questionnaire. This notice and any chat acknowledgment are not authorization.",
  ].join("\n");
  return {
    id: newId("consent"),
    role: "user",
    content: [{ type: "text", text }],
    source: { kind: "decision-engine-consent", form: "notice", summary: text.slice(0, 120) },
  };
}

export function buildConfirmNotice(request) {
  const text = [
    `[decision-engine-consent] ${safeRef(request?.tool) ?? "This tool"} reported CONFIRM_REQUIRED${safeRef(request?.callId) ? ` for call ${request.callId}` : ""}.`,
    "This is a tool-specific error, not approval. Check the matching tool result and tool schema. Only if the tool documents a confirm field and the user explicitly authorized this exact effect, retry once with only confirm changed to true. Otherwise stop and ask. Any plugin or host approval remains required.",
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
