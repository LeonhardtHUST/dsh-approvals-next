import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { backfillFromTelemetry } from "../lib/stats-store.js";

const run = promisify(execFile);
const entry = new URL("../lib/index.js", import.meta.url).href;

// Run apply() in a separate process with no live credentials or model client.
// All plugin writes stay inside the fixture home. The hook
// inputs and results are synthetic; no tool body is executed by this test.
const fixture = `
  import assert from 'node:assert/strict';
  const { apply } = await import(${JSON.stringify(entry)});
  let fetches = 0;
  globalThis.fetch = async () => { fetches += 1; throw new Error('unexpected fixture request'); };
  const hooks = new Map();
  const tools = { guard() {}, executable() { return {}; } };
  const root = '/private-audit-fixture-root';
  const session = { id: 'audit-session-fixture', header: { cwd: root }, snapshotEvents: () => [] };
  const services = {
    tools,
    permissionPresets: { current: () => 'fixture', resolve: () => ({ approval: 'never', sandbox: 'danger-full-access' }) },
    approval: { overrideOf: () => 'never' },
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access', workspaceRoot: root }) },
    fs: { resolve: async (path) => path, contains: (base, target) => target.startsWith(base + '/') },
  };
  const ctx = {
    get: (name) => services[name],
    on(name, fn) { hooks.set(name, [...(hooks.get(name) ?? []), fn]); },
    effect() {}, inject() {}, plugin() {}, logger: { info() {}, warn() {}, debug() {} },
  };
  apply(ctx, {});
  let delegated = 0;
  for (const [callId, name, args, ok] of [
    ['audit-fixture-read', 'list_agents', {}, true],
    ['audit-fixture-invalid', 'write', {
      file_path: root + '/private-audit-fixture-target', content: 'private-audit-fixture-body', sandbox_permissions: 'workspace-write',
    }, false],
  ]) {
    const exec = { callId, name, arguments: args, agent: { id: session.id, session }, token: Symbol(), signal: new AbortController().signal };
    const gate = await hooks.get('tools/pre-execute')[0](exec, () => { delegated += 1; return { kind: 'allow' }; });
    assert.equal(gate.kind, ok ? 'allow' : 'deny');
    for (const handler of hooks.get('tools/result')) handler(exec, ok ? { isError: false, value: 'private-audit-fixture-output' } : { isError: true });
  }
  assert.equal(delegated, 1);
  assert.equal(fetches, 0);
  process.on('beforeExit', () => assert.equal(fetches, 0));
`;

for (const detailsEnabled of [false, true]) test(`guard result round-trips without double counting (details ${detailsEnabled ? "on" : "off"})`, async () => {
  const home = await mkdtemp(join(tmpdir(), "de-audit-persist-"));
  try {
    const data = join(home, "plugins", "dsh-decision-engine");
    await mkdir(data, { recursive: true });
    await writeFile(join(data, "config.yml"), [
      "enabled: true", "serverProvider: false", "guardPolicyMode: enforce", "pointAuthorize: enforce", `decisionsTabEnabled: ${detailsEnabled}`, "decisionsSplitMode: single", "",
    ].join("\n"));
    await run(process.execPath, ["--input-type=module", "-e", fixture], {
      cwd: home, timeout: 15000,
      env: {
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        HOME: home, USERPROFILE: home, DSH_HOME: home, TMPDIR: home, TMP: home, TEMP: home,
        DECISION_SERVER_CONFIG_TOKEN: "fixture",
      },
    });
    const raw = await readFile(join(data, "telemetry.jsonl"), "utf8");
    const entries = raw.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(entries.length, 4);
    assert.doesNotMatch(raw, /private-audit-fixture-/);
    for (const [callId, requestedMode, outcome] of [["audit-fixture-read", "none", "reported-success"], ["audit-fixture-invalid", "workspace-write", "reported-error"]]) {
      const rows = entries.filter(({ audit }) => audit.call_id === callId).map(({ audit }) => audit);
      assert.deepEqual(rows.map(({ auditPhase }) => auditPhase), ["plugin_decision", "host_result"]);
      assert.match(rows[0].auditId, /^[a-f0-9-]{36}$/);
      assert.equal(rows[1].auditId, rows[0].auditId);
      assert.equal(rows[0].baseAction, callId === "audit-fixture-read" ? "delegate" : "deny");
      assert.equal(rows[0].pluginReturnedAction, callId === "audit-fixture-read" ? "defer_to_host" : "deny");
      assert.equal(rows[1].effectOutcome, outcome);
      const decisions = rows.map(({ decisionResult }) => decisionResult);
      assert.deepEqual(decisions.map(({ phase }) => phase), ["plugin_decision", "host_result"]);
      assert.deepEqual(decisions.map(({ auditId }) => auditId), [rows[0].auditId, rows[0].auditId]);
      assert.deepEqual(decisions[0].decision, decisions[1].decision);
      assert.equal(decisions[1].host.effectOutcome, outcome);
      assert.equal(decisions[1].host.finalAction, "unknown");
      assert.equal(rows[1].hostFinalAction, "unknown");
      assert.equal(rows[1].permission.sandboxMode, "danger-full-access");
      assert.equal(rows[1].permission.requestedMode, requestedMode);
      assert.equal(rows[1].effect.workspaceRootCount, 1);
    }
    assert.equal((await backfillFromTelemetry({ dir: data })).length, 2);
    const details = join(data, "logs", "decisions.jsonl");
    if (detailsEnabled) {
      const detailRaw = await readFile(details, "utf8");
      assert.doesNotMatch(detailRaw, /private-audit-fixture-/);
      const detailRows = detailRaw.trim().split("\n").map((line) => JSON.parse(line));
      assert.equal(detailRows.length, 2);
      assert.deepEqual(detailRows.map(({ decisionResult }) => decisionResult), entries.filter(({ audit }) => audit.auditPhase === "plugin_decision").map(({ audit }) => audit.decisionResult));
    } else {
      await assert.rejects(readFile(details, "utf8"), { code: "ENOENT" });
    }
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 6, retryDelay: 20 });
  }
});
