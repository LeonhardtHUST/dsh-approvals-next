// Manual, offline compatibility check using the installed DSH pipeline module.
// Usage: node scripts/verify-host-guard-pipeline.mjs <host-pipeline.js> [guard-listener.js]
// No real tool bodies, file IO, model calls, or human approval requests are dispatched.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { createConsentQueue } from "../lib/guard/consent-queue.js";
import { CONSENT_APPROVE, PANEL_ACKNOWLEDGE } from "../lib/guard/consent.js";
import { createAllowlistStore } from "../lib/guard/session-allowlist.js";
import { registerConsentPrompt } from "../lib/guard/notices.js";

const [pipelinePath, listenerPath] = process.argv.slice(2);
assert.ok(pipelinePath, "pass the installed dsh-tools pipeline module path");
const { ToolExecutionPipeline, executeToolBatch } = await import(pathToFileURL(resolve(pipelinePath)).href);
const guardUrl = listenerPath ? pathToFileURL(resolve(listenerPath)) : new URL("../lib/guard/listener.js", import.meta.url);
const { mountGuard } = await import(guardUrl);
const { createConsentPanelRoute } = await import(new URL("./consent-panel.js", guardUrl));

function fixture({ mode = "danger-full-access", approval = "never", guardEnabled = true, rejectRead = false, receipt = false, survey, shellProbe, treeRoot } = {}) {
  const hooks = new Map();
  const audits = [], events = [], dispatched = [], requests = [];
  const workspace = "/virtual-workspace";
  let guard;
  const tools = {
    guard(fn) { guard = fn; },
    checkGuards(exec) { return guard?.(exec); },
    executable(name) {
      if (!["list_agents", "write"].includes(name) && !(shellProbe && name === "pwsh")) return undefined;
      return {
        name,
        output: { schema: { type: "string" }, render: () => [] },
        execute: async (_args, exec) => {
          if (name === "pwsh") await services.workingDirectory.ensure(exec.agent, exec.signal);
          dispatched.push(name);
          return "in-memory";
        },
      };
    },
  };
  const services = {
    tools,
    permissionPresets: { current: () => "fixture", resolve: () => ({ approval, sandbox: mode }) },
    approval: {
      overrideOf: () => approval,
      request({ callId, toolName }) {
        requests.push(toolName);
        events.push({ type: "approval/asked", seq: 1, data: { id: "fixture-approval", callId, toolName } },
          { type: "approval/decided", seq: 2, data: { id: "fixture-approval", outcome: "rejected" } });
        return "rejected";
      },
    },
    sandboxPolicy: { resolve: () => ({ mode, workspaceRoot: workspace }) },
    fs: { resolve: async (path) => path, contains: (root, target) => target.startsWith(`${root}/`) },
  };
  // The actual host pipeline runs all stages. The transport, registry, body and
  // approval backend are deterministic in-memory seams, not production services.
  const ctx = {
    tools,
    get: (name) => services[name],
    on: (event, fn) => hooks.set(event, fn),
    waterfall: (_carrier, event, ...args) => hooks.get(event)?.(...args) ?? args.at(-1)(),
    events: { dispatch: (_method, [, name]) => hooks.has(name) ? [hooks.get(name)] : [] },
    logger: { warn(message) { assert.fail(message); } },
  };
  const messages = [];
  const agent = { id: "fixture-session", session: { id: "fixture-session", header: { cwd: workspace }, snapshotEvents: () => events,
    append(type, data) { messages.push({ type, data }); return { seq: messages.length }; },
  } };
  if (survey) services.userQuestions = survey.serviceFor(agent);
  if (treeRoot) {
    agent.session.header.origin = "subagent";
    agent.id = agent.session.id = "fixture-child";
    agent.ctx = { get: (name) => services[name] };
    services.subagents = {
      rootOf(actual) { assert.equal(actual, agent); return treeRoot; },
      namesOf() { return { self: "worker/nested" }; },
    };
  }
  if (shellProbe) {
    services.workingDirectory = { get: () => shellProbe.cwd, ensure: (agent, signal) => hooks.get("working-directory/access")(
      { agent, path: null, signal }, async () => shellProbe.cwd,
    ) };
    services.userQuestions = { ask: async ({ questions }) => ({ answers: [{ id: questions[0].id, selected: [CONSENT_APPROVE] }] }) };
  }
  const pipeline = new ToolExecutionPipeline(ctx, rejectRead ? {
    reject: (name) => name === "list_agents" ? new Error("fixture host pre-dispatch rejection") : undefined,
  } : {});
  if (guardEnabled) mountGuard(ctx, {
    getConfig: () => ({ enabled: true, guardPolicyMode: "enforce", guardCallerReceipt: receipt }), reloadOwnConfig: async () => {},
    effectivePointModes: () => ({ authorize: "enforce" }), client: {},
    logDecision: async ({ audit }) => audits.push(audit), recordGuardDetail() {},
    ...(survey === undefined ? {} : { consentQueue: survey.queue, allowlist: survey.allowlist }),
  });
  return { audits, dispatched, requests, messages, async batch(name, args, signal = new AbortController().signal) {
    await executeToolBatch({ calls: [{ id: "fixture-call", name, arguments: JSON.stringify(args) }],
      agent, signal, log: { turn: 1, step: 1 } }, pipeline, () => 1);
    return messages.find(({ type }) => type === "tool/result")?.data;
  }, async run(name, args, afterPrepare) {
    const prepared = await pipeline.prepare({ agent, name, arguments: args, callId: "fixture-call", signal: new AbortController().signal });
    afterPrepare?.(prepared);
    const outcome = prepared.kind === "dispatch" ? await pipeline.dispatch(prepared.exec) : prepared;
    return pipeline.complete(prepared.exec, outcome);
  } };
}

for (const guardEnabled of [false, true]) {
  const env = fixture({ guardEnabled });
  assert.equal((await env.run("list_agents", {})).isError, false);
  assert.deepEqual(env.dispatched, ["list_agents"]);
  assert.deepEqual(env.requests, []);
  assert.equal(env.audits.length, guardEnabled ? 2 : 0);
  if (guardEnabled) {
    const [decision, outcome] = env.audits;
    assert.equal(decision.pluginReturnedAction, "defer_to_host");
    assert.equal(decision.auditPhase, "plugin_decision");
    assert.equal(outcome.auditId, decision.auditId);
    assert.equal(outcome.auditPhase, "host_result");
    assert.equal(outcome.effectOutcome, "reported-success");
    assert.equal(outcome.hostFinalAction, "unknown");
  }
}

const write = { file_path: "/virtual-workspace/fixture", content: "fixture", justification: "fixture only" };
const narrower = fixture();
const invalid = await narrower.run("write", { ...write, sandbox_permissions: "workspace-write" });
assert.equal(invalid.isError, true);
assert.equal(invalid.error.info.code, "DECISION_ENGINE_INVALID_PERMISSION_REQUEST");
assert.equal(narrower.audits[0].reasonCode, "invalid-sandbox-permission-request");
assert.deepEqual(narrower.dispatched, []);
assert.deepEqual(narrower.requests, []);

const noApproval = fixture({ mode: "workspace-write" });
const denied = await noApproval.run("write", { ...write, sandbox_permissions: "danger-full-access" });
assert.equal(denied.isError, true);
assert.equal(denied.error.info.code, "DECISION_ENGINE_APPROVAL_DISABLED");
assert.deepEqual(noApproval.dispatched, []);
assert.deepEqual(noApproval.requests, []);

const ask = fixture({ mode: "workspace-write", approval: "ask" });
assert.equal((await ask.run("write", { ...write, sandbox_permissions: "danger-full-access" })).isError, true);
assert.deepEqual(ask.requests, ["write"]);
assert.deepEqual(ask.dispatched, []);
assert.equal(ask.audits[0].pluginReturnedAction, "ask");
assert.equal(ask.audits[1].hostApprovalStatus, "rejected");
assert.equal(ask.audits[1].hostFinalAction, "unknown");

// Check the actual installed host's message builder, not just plugin info.
const wire = fixture({ mode: "workspace-write", receipt: true });
const pluginDenied = await wire.batch("write", { ...write, sandbox_permissions: "danger-full-access" });
assert.equal(pluginDenied.error.code, "DECISION_ENGINE_APPROVAL_DISABLED");
assert.equal(pluginDenied.message.role, "tool");
assert.equal(pluginDenied.message.isError, true);
assert.notEqual(pluginDenied.message.content[0].text, undefined);
const wireText = pluginDenied.message.content[0].text;
assert.equal(wireText.split("DecisionReceiptV1:").length, 2);
const decoded = JSON.parse(wireText.split("DecisionReceiptV1: ")[1]);
assert.deepEqual(decoded, { v: 1, action: "deny", code: "approval-policy-never", trigger: "privilege-change-requires-approval", next: "stop_until_approval_available" });
assert.equal(pluginDenied.message.error, undefined);
assert.deepEqual(wire.dispatched, []);

const nativeWire = fixture({ mode: "workspace-write", approval: "ask", receipt: true });
const nativeDenied = await nativeWire.batch("write", { ...write, sandbox_permissions: "danger-full-access" });
assert.equal(nativeDenied.error.code, "APPROVAL_REJECTED");
assert.equal(nativeDenied.message.isError, true);
assert.doesNotMatch(nativeDenied.message.content[0].text, /DecisionReceiptV1:/);
assert.deepEqual(nativeWire.dispatched, []);
const successWire = fixture({ receipt: true });
const delegated = await successWire.batch("list_agents", {});
assert.equal(delegated.message.isError, false);
assert.doesNotMatch(JSON.stringify(delegated.message), /DecisionReceiptV1:/);
assert.deepEqual(successWire.dispatched, ["list_agents"]);

// A host rejection before pre-execute must not produce a plugin decision row.
const hostDenied = fixture({ rejectRead: true });
assert.equal((await hostDenied.run("list_agents", {})).isError, true);
assert.deepEqual(hostDenied.dispatched, []);
assert.deepEqual(hostDenied.audits, []);
const unknown = fixture({ guardEnabled: false });
const missing = await unknown.run("fixture_unregistered_tool", {});
assert.equal(missing.isError, true);
assert.equal(missing.error.info.code, "UNKNOWN_TOOL");
assert.deepEqual(unknown.dispatched, []);

// The actual registry can distinguish these fixtures when the unrestricted
// catalog is available. The execution lookup alone collapses both to absent.
const pipelineUrl = pathToFileURL(resolve(pipelinePath));
const requireHost = createRequire(pipelineUrl);
const hostModule = (name) => import(pathToFileURL(requireHost.resolve(name)).href);
const { Context } = await hostModule("@deepseek-ai/cordis");
const { createScope } = await hostModule("@deepseek-ai/dsh-scope");
const { LlmRuntime, LlmAdapter } = await hostModule("@deepseek-ai/dsh-llm");
// The installed runtime performs its normal model/tool/message projection.
// The adapter itself only captures the request; no provider IO is possible.
const isolatedLlm = new Context();
const llmFiber = isolatedLlm.plugin(LlmRuntime);
await setImmediate();
const dispatches = [];
class CaptureAdapter extends LlmAdapter {
  async *stream(options) {
    dispatches.push(options);
    yield { type: "finish", reason: { kind: "stop" } };
  }
}
const disposeCapture = isolatedLlm.llm.registerAdapter(["fixture-adapter"], new CaptureAdapter());
await setImmediate();
try {
  for (const { message } of [pluginDenied, nativeDenied, delegated]) {
    const chunks = [];
    for await (const chunk of isolatedLlm.llm.stream({ provider: "fixture-adapter", model: "capture-only", messages: [message], tools: [],
      signal: new AbortController().signal })) chunks.push(chunk);
    assert.deepEqual(chunks.map((chunk) => chunk.reason?.kind), ["stop"], JSON.stringify(chunks));
    const request = dispatches.at(-1);
    assert.deepEqual(request.messages[0], message);
    assert.equal(request.messages.length, 1);
  }
  assert.equal(dispatches.length, 3);
} finally {
  disposeCapture();
  await llmFiber.dispose();
}

const { ToolsService } = await import(new URL("./index.js", pipelineUrl));
const registry = new Context();
registry.provide("systemPrompt", { tools() {} });
const fiber = registry.plugin(ToolsService);
await setImmediate();
assert.ok(registry.tools, "host registry did not activate");
const registeredTool = "fixture_inventory";
registry.tools.register({
  name: registeredTool,
  output: { schema: { type: "string" }, render: () => [] },
  execute: () => assert.fail("registry introspection cannot dispatch"),
});
const scope = {};
const scoped = createScope(registry, scope);
try {
  assert.ok(registry.tools.executable(registeredTool, scope));
  scoped.ctx.get("tools").restrict({ deny: [registeredTool] });
  assert.ok(registry.tools.get(registeredTool), "restricted tool remains registered");
  assert.equal(registry.tools.executable(registeredTool, scope), undefined);
  assert.equal(registry.tools.get("fixture_unregistered_tool"), undefined);
  assert.equal(registry.tools.executable("fixture_unregistered_tool", scope), undefined);
} finally {
  await scoped.dispose();
  fiber.dispose();
}

// Real host pipeline and questions service. Only the browser answerer is stubbed.
// Two outcomes of the same blocked call: an acknowledgement without a panel
// decision stays pending (an error result is unavoidable there), while a panel
// approval must settle the *same* call successfully — no error card at all.
const { UserQuestionService } = await hostModule("@deepseek-ai/dsh-user-questions");

async function blockedCareCase(decide) {
  const queue = createConsentQueue();
  const allowlist = createAllowlistStore();
  const opened = Promise.withResolvers();
  const reply = Promise.withResolvers();
  let answererScope;
  const baseQuestions = new Context();
  const questionFiber = baseQuestions.plugin(UserQuestionService);
  try {
    await setImmediate();
    const waitEnv = fixture({ mode: "workspace-write", approval: "never", receipt: true, survey: {
      queue,
      allowlist,
      serviceFor(agent) {
        baseQuestions.provide("agents", { get: (id) => id === agent.id ? agent : undefined });
        answererScope = createScope(baseQuestions, agent);
        answererScope.ctx.on("user-questions/request", (request) => { opened.resolve(request); return reply.promise; });
        return baseQuestions.userQuestions;
      },
    } });
    let completed = false;
    const blocked = waitEnv.batch("write", { ...write, sandbox_permissions: "danger-full-access" }).then((result) => { completed = true; return result; });
    const questionRequest = await Promise.race([opened.promise, blocked.then(() => assert.fail("returned without opening the survey"))]);
    assert.equal(questionRequest.agent.session.id, "fixture-session");
    const [question] = questionRequest.questions;
    assert.equal(question.intent, undefined);
    assert.equal(queue.list("fixture-session").length, 1);
    await setImmediate();
    assert.equal(completed, false, "tool batch advanced before the user answered");
    assert.deepEqual(waitEnv.requests, [], "native approval must not be called in never mode");
    assert.deepEqual(waitEnv.dispatched, []);
    await decide?.(queue, allowlist);
    reply.resolve({ answers: [{ id: question.id, selected: [PANEL_ACKNOWLEDGE] }] });
    const result = await blocked;
    return { waitEnv, result, queue };
  } finally {
    await answererScope?.dispose();
    await questionFiber.dispose();
  }
}

{
  const { waitEnv, result, queue } = await blockedCareCase();
  assert.equal(result.message.isError, true);
  assert.match(result.message.content[0].text, /await_plugin_consent/);
  assert.equal(queue.list("fixture-session").length, 1, "survey acknowledgement is not an approval");
  assert.deepEqual(waitEnv.dispatched, []);
  assert.equal(waitEnv.audits[0].reasonCode, "plugin-consent-required");
}
{
  const { waitEnv, result, queue } = await blockedCareCase(async (pending, allowlist) => {
    const [ticket] = pending.list("fixture-session");
    const decided = pending.take(ticket.id, "approve");
    assert.equal(decided?.action, "approve");
    assert.ok(await allowlist.add({ ...decided, oneShot: true }), "the panel POST records one grant");
  });
  assert.equal(result.message.isError, false, "an approved pending call must not surface as a tool error");
  assert.deepEqual(waitEnv.dispatched, ["write"], "the approved call runs in place");
  assert.equal(waitEnv.audits[0].reasonCode, "plugin-survey-approved");
  assert.equal(waitEnv.audits[0].consent, "approved");
  assert.equal(queue.list("fixture-session").length, 0);
}

// Use installed Connection's real admission and dispatcher with an ephemeral
// credential provider; it must admit a browser but not let API peers use the panel.
const connectionCtx = new Context();
let fixtureCredential;
connectionCtx.provide("credentials", { async modifyRecord(_key, update) {
  fixtureCredential = (await update(fixtureCredential)) ?? fixtureCredential;
  return fixtureCredential;
} });
const connectionFiber = connectionCtx.plugin(await hostModule("@deepseek-ai/dsh-client-connection"), {});
await connectionFiber;
const connection = connectionCtx.connection;
const authority = "localhost:3080";
const issueFixtureCookie = (endpoint, method, expectedStatus) => {
  let status, cookie;
  const response = { writeHead(code, headers) { status = code; cookie = headers?.["set-cookie"]?.split(";", 1)[0]; }, end() {} };
  connection[method]({ method: "GET", url: connection.authenticatedUrl(`http://${authority}${endpoint}`), headers: { host: authority } }, response);
  assert.equal(status, expectedStatus);
  assert.ok(cookie, "expected a fresh synthetic authentication cookie");
  return cookie;
};
const browserCookie = issueFixtureCookie("/", "authorizeIndex", 303);
const apiNone = issueFixtureCookie("/connect", "authorizeConnect", 302);
const apiAnswer = issueFixtureCookie("/connect?interactions=answer", "authorizeConnect", 302);
const dispatcher = connection.createSharedFetchHandler("/api");

// The tool body and host tree identity are fixtures, but the pipeline and HTTP
// admission/dispatcher are the installed Host's implementation.
try { for (const action of ["approve", "reject"]) {
  const queue = createConsentQueue();
  const allowlist = createAllowlistStore();
  const enrolled = Promise.withResolvers();
  const signal = AbortSignal.timeout(3000);
  const treeRoot = { id: "fixture-root", session: { id: "fixture-root" } };
  const env = fixture({ mode: "workspace-write", receipt: true, treeRoot, shellProbe: { cwd: resolve("fixture-a") }, survey: {
    queue: { ...queue, add(input) { const ticket = queue.add(input); enrolled.resolve(ticket); return ticket; } },
    allowlist,
    serviceFor() {},
  } });
  const route = createConsentPanelRoute({ connection, queue, allowlist, reloadConfig: async () => {}, enabled: () => true });
  const disposeRoute = connection.fetch.register(route);
  const fetchPanel = (viewer, body, cookie = browserCookie) => {
    const request = new Request(`http://dsh.internal${route.path}?sessionId=${viewer}`, {
      headers: { host: authority, cookie, "content-type": "application/json" },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
    const admission = connection.admit(request);
    return admission.peer ? dispatcher.fetch(request, admission.peer) : new Response(null, { status: admission.rejection });
  };
  const run = env.batch("pwsh", { command: "Remove-Item -Recurse fixture-only.txt" }, signal);
  const ticket = await Promise.race([enrolled.promise, run.then(() => assert.fail("host result arrived without a pending child ticket")),
    delay(3000, undefined, { ref: false }).then(() => assert.fail("the host did not enqueue a child ticket"))]);
  assert.deepEqual(env.dispatched, []);
  const [card] = (await (await fetchPanel(treeRoot.id)).json()).pending;
  assert.equal(card.id, ticket.id);
  assert.equal(card.sessionId, "fixture-child");
  assert.equal(card.requesterName, "worker/nested");
  for (const apiCookie of [apiNone, apiAnswer]) {
    assert.equal((await fetchPanel(treeRoot.id, undefined, apiCookie)).status, 403);
    assert.equal((await fetchPanel(treeRoot.id, { id: card.id, action }, apiCookie)).status, 403);
  }
  assert.equal((await fetchPanel(treeRoot.id, undefined, "")).status, 401);
  assert.equal((await fetchPanel("foreign-root", { id: card.id, action })).status, 404);
  assert.equal((await fetchPanel(treeRoot.id, { id: card.id, action })).status, 200);
  assert.equal((await fetchPanel(treeRoot.id, { id: card.id, action })).status, 404);
  const result = await run;
  assert.equal(result.message.isError, action === "reject");
  assert.deepEqual(env.dispatched, action === "approve" ? ["pwsh"] : []);
  assert.deepEqual(env.requests, [], "the plugin channel must not request native approval under never");
  assert.deepEqual(await allowlist.list(), [], "no standing or spare one-shot grant survives");
  assert.equal(queue.list(treeRoot.id).length, 0);
  await disposeRoute();
} } finally { await connectionFiber.dispose(); }

{
  const shellProbe = { cwd: resolve("fixture-a") };
  const env = fixture({ shellProbe });
  const args = { command: "Remove-Item -Recurse fixture-only.txt", workdir: "relative" };
  const changed = await env.run("pwsh", args, (prepared) => {
    assert.equal(prepared.kind, "dispatch", "approval and prepare must have passed at the original cwd");
    shellProbe.cwd = resolve("fixture-b");
  });
  assert.equal(changed.isError, true);
  assert.deepEqual(env.dispatched, [], "changing cwd after prepare must not reach the in-memory effect");
  assert.equal((await env.run("pwsh", args)).isError, false);
  assert.deepEqual(env.dispatched, ["pwsh"]);
}

{
  const { SystemPrompt } = await hostModule("@deepseek-ai/dsh-system-prompt");
  const ctx = new Context();
  const host = ctx.plugin(SystemPrompt, {});
  await host;
  ctx.systemPrompt.context({ name: "approval:policy", order: ctx.systemPrompt.getContextOrder("APPROVAL_POLICY"), text: () => "Native approval is disabled." });
  const plugin = registerConsentPrompt(ctx, { getConfig: () => ({ enabled: true }), effectivePointModes: () => ({ authorize: "enforce" }) });
  await plugin;
  const assemble = () => ctx.systemPrompt.assemble({ agent: { session: {} } });
  try {
    const { contexts } = await assemble();
    const native = contexts.findIndex(({ name }) => name === "approval:policy");
    const recovery = contexts.findIndex(({ name }) => name === "decision-engine:approval-recovery");
    assert.ok(native >= 0 && recovery > native, "the plugin augments rather than replaces native policy");
    assert.match(contexts[recovery].text, /does not disable Decision Engine/);
  } finally {
    await plugin.dispose();
    assert.ok(!(await assemble()).contexts.some(({ name }) => name === "decision-engine:approval-recovery"));
    await host.dispose();
  }
}

console.log("Host pipeline: never-mode survey, root panel approval/rejection of a waiting child, and prompt assembly passed (in-memory fixtures only)");
