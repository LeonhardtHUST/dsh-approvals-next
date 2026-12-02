/**
 * In-conversation notices the guard injects.
 *
 * The host validates `user/message` appends strictly: the message must carry a
 * non-empty `id`, `role: "user"`, a `source.kind` and a `content` array. A
 * missing `id` throws inside `session.append`, which used to be swallowed and
 * silently dropped every notice — so these builders are the single place that
 * constructs the shape, and they are covered by tests.
 */
const newId = (kind) => `decision-engine:${kind}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;

export function buildConsentNotice(request, { hasAskUserTool } = {}) {
  const head = `[decision-engine-consent] This call did not run; it is queued for approval in the Approvals tab (id ${request?.id ?? "unknown"}).`;
  const lines = hasAskUserTool === true
    ? [
        head,
        "Call ask_user_question now and wait for the answer (options: Approved / Cancel).",
        "After Approved, retry this exact call with unchanged arguments; after Cancel, stop. Do not bypass.",
        "Do nothing else and never self-approve until the user answers.",
      ]
    : [
        head,
        "No questionnaire tool is available in this session: ask the user to confirm it in the Approvals tab, then stop this attempt.",
        "When the user says it is approved, retry this exact call with unchanged arguments. Do not bypass and never self-approve.",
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
    "If this effect is exactly what the user asked for, retry the same call once with confirm: true (otherwise stop and ask the user).",
    "Do not retry the same arguments without confirm, and never auto-confirm unrelated writes.",
  ].join("\n");
  return {
    id: newId("confirm"),
    role: "user",
    content: [{ type: "text", text }],
    source: { kind: "decision-engine-confirm", form: "notice", summary: text.slice(0, 120) },
  };
}
