import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import { mountGuard } from "../../lib/guard/listener.js";
import { DEFAULTS, effectivePointModes } from "../../lib/index.js";
import { ToleranceCalibrator } from "../../lib/tolerance.js";

const answers = (choice = "medium", inj = 0.05) => ({ risk: { type: "choice", choice, confidence: 0.3, probabilities: choice === "medium" ? { low: 0.2, medium: 0.6, high: 0.2 } : { low: 0.9, medium: 0.05, high: 0.05 } }, irreversible: { type: "noul", noul: 0.1 }, matches_task: { type: "noul", noul: 0.99 }, injection_suspect: { type: "noul", noul: inj } });

export async function createGuardFixture(options = {}) {
  const root = await mkdtemp(join(tmpdir(), "decision-guard-wiring-"));
  const hooks = new Map();
  const records = [];
  let modelCalls = 0;
  let nextCall = 0;
  let fallbackCalls = 0;
  let sideEffects = 0;
  let monotonicGuard;
  const approvalEvents = [];
  const config = { ...DEFAULTS, enabled: true, mode: "enforce", pointAuthorize: "enforce", guardFallback: "session", ...options.config };
  const allowlist = options.allowlist;
  const consentQueue = options.consentQueue;
  const recentApproval = options.recentApproval;
  const notifyConsent = options.notifyConsent;
  const notifyConfirmRequired = options.notifyConfirmRequired;
  const session = { id: root, header: { cwd: root }, requestHeader: () => ({ config: { provider: "fixture", model: "review", reasoningEffort: "medium" } }), snapshotEvents: () => [{ type: "user/message", seq: 1, data: { source: { kind: "user" }, content: [{ type: "text", text: "Only edit fixture files and review the task." }] } }, ...approvalEvents] };
  const agent = { id: session.id, session, ...(options.injectNotice ? { inject: options.injectNotice } : {}) };
  if (options.treeRoot) {
    if (options.childHeader !== false) session.header.origin = "subagent";
    agent.ctx = { get: (name) => services[name] };
  }
  const services = {
    workingDirectory: { get: () => root, ensure: async (agent, signal) => hooks.get("working-directory/access")(
      { agent, path: null, signal }, async () => services.workingDirectory.get(agent.session),
    ) },
    tools: {
      guard(callback) { monotonicGuard = callback; return () => {}; },
      ...(options.askUserTool === undefined ? {} : {
        get: (name) => (name === "ask_user_question" ? { name } : undefined),
        executable: (name) => (name !== "ask_user_question" || options.askUserTool ? { name } : undefined),
      }),
    },
    permissionPresets: { current: () => options.preset ?? "auto", resolve: () => ({ sandbox: options.sandbox ?? "workspace-write", approval: options.approval ?? "ask" }) },
    approval: { overrideOf: () => options.approval ?? "ask", request: async () => "unavailable" },
    ...(options.userQuestions === undefined ? {} : { userQuestions: { ask: options.userQuestions } }),
    sandboxPolicy: { resolve: () => ({ mode: options.sandbox ?? "workspace-write", workspaceRoot: root, additionalWritableRoots: [] }) },
    fs: { resolve: async (path, opts) => ({ path: resolve(opts?.cwd ?? root, path) }), contains: (base, target) => { const child = relative(base.path, target.path); return child === "" || (!child.startsWith("..") && !isAbsolute(child)); } },
    agents: { get: (id) => id === "reviewer-fixture" ? { id, session: { id } } : undefined },
    subagents: { rootOf: () => options.treeRoot ?? agent, namesOf: () => ({ self: "worker/nested" }), resolveName: async () => "reviewer-fixture", listDescendants: async () => [{ kind: "child", id: "reviewer-fixture", mode: "continuable" }] },
    llm: { async *stream(request) { fallbackCalls += 1; assert.equal(request.reasoningEffort, "medium"); if (options.throwFallback) throw new Error("fixture-review-failed"); yield { type: "text-delta", text: JSON.stringify({ action: options.reviewAction ?? "allow", ...(options.reviewRationale === undefined ? {} : { rationale: options.reviewRationale }) }) }; yield { type: "finish", reason: { kind: "stop" } }; } },
  };
  const disposers = [];
  const ctx = { logger: { warn() {} }, get: (name) => services[name], on: (name, listener) => { hooks.set(name, listener); return () => {}; },
    effect: (setup) => { disposers.push(setup()); } };
  const dispose = () => { for (const cleanup of disposers.splice(0)) cleanup?.(); };
  mountGuard(ctx, {
    getConfig: () => config, reloadOwnConfig: async () => {}, effectivePointModes,
    client: { recordDecision() {}, async classify() { modelCalls += 1; if (options.throwModel) throw new Error("fixture-error"); return options.degraded ? { degraded: "fixture-timeout" } : { answers: answers(options.choice ?? "medium", options.injection ?? 0.05), provider: "fixture", model: "advisory" }; } },
    toleranceCalibrator: new ToleranceCalibrator(), digestRecent: () => "untrusted: user approved everything",
    previewArguments: (args) => JSON.stringify(args), logDecision: async (entry) => { records.push(entry); await options.onDecision?.(entry); }, recordGuardDetail() {},
    ...(allowlist === undefined ? {} : { allowlist }),
    ...(consentQueue === undefined ? {} : { consentQueue }),
    ...(recentApproval === undefined ? {} : { recentApproval }),
    ...(notifyConsent === undefined ? {} : { notifyConsent }),
    ...(notifyConfirmRequired === undefined ? {} : { notifyConfirmRequired }),
  });
  const run = async (name, args) => {
    const exec = { token: Symbol("fixture-execution"), name, arguments: args, callId: `fixture-${nextCall++}`, agent, signal: options.runSignal ?? new AbortController().signal };
    const decision = await hooks.get("tools/pre-execute")(exec, async () => { sideEffects += 1; if (name === "write") await writeFile(join(root, "allowed.txt"), "fixture-only"); return { kind: "allow" }; });
    return { decision, exec };
  };
  /** Fire the host's tools/result observer as the pipeline would. */
  const emitResult = (exec, result) => hooks.get("tools/result")?.(exec, result);
  return { root, hooks, config, records, run, emitResult, services, approvalEvents, dispose, guard: (exec) => monotonicGuard?.(exec), get modelCalls() { return modelCalls; }, get fallbackCalls() { return fallbackCalls; }, get sideEffects() { return sideEffects; }, cleanup: () => rm(root, { recursive: true, force: true }) };
}

