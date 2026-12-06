/**
 * 「有调用在等审批」的外部通知（DE → Notifier 公开面）。
 *
 * 防的是这几类错：
 *   1. Notifier 没装 / 被禁用时把审批路径拖下水（应为静默跳过，返回 false）。
 *   2. 把命令或参数预览推给外部系统（只允许工具名与票据号）。
 *   3. 推送失败或抛错影响审批判定（旁路，永不改变放行结果）。
 *   4. 一次票据生成静默地什么都不发，让人以为「配了就会收到」。
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createApprovalPendingNotifier } from "../lib/guard/notices.js";

const tick = () => new Promise((resolve) => setImmediate(resolve));

function recorder(outcome = { ok: true, delivered: ["desktop"], skipped: [], failed: [] }) {
  const calls = [];
  return {
    calls,
    facade: {
      version: "0.7",
      enabled: () => true,
      push(message, options) { calls.push({ message, options }); return Promise.resolve(outcome); },
    },
  };
}

test("a pending ticket is pushed to the notifier with only the tool and ticket id", async () => {
  const { calls, facade } = recorder();
  const note = createApprovalPendingNotifier({ resolve: () => facade });
  assert.equal(note({ session: { id: "s1" } }, { tool: "pwsh", requestId: "t1" }), true);
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.sourceName, "decision-engine");
  const text = `${calls[0].message.title}${calls[0].message.content}`;
  assert.match(text, /pwsh/);
  assert.match(text, /t1/);
  // 通知是外部系统：命令与参数预览一律不得出现。
  for (const leaked of ["Remove-Item", "--token", "cwd", "signature"]) assert.equal(text.includes(leaked), false, `${leaked} must never be pushed`);
});

test("no notifier, a disabled notifier and a throwing push all stay silent", async () => {
  const rows = [];
  assert.equal(createApprovalPendingNotifier({ resolve: () => undefined })({}, { tool: "pwsh" }), false);
  assert.equal(createApprovalPendingNotifier({ resolve: () => ({ enabled: () => false, push() { assert.fail("must not push"); } }) })({}, { tool: "pwsh" }), false);
  assert.equal(createApprovalPendingNotifier({ resolve: () => { throw new Error("service lookup failed"); } })({}, { tool: "pwsh" }), false);
  const throwing = { enabled: () => true, push() { throw new Error("adapter exploded"); } };
  assert.equal(createApprovalPendingNotifier({ resolve: () => throwing, diagnostics: (row) => rows.push(row) })({}, { tool: "pwsh" }), false);
  await tick();
  assert.equal(rows.length, 1, "a throwing push is diagnosed, not raised");
  assert.equal(rows[0].reason, "push-threw");
});

test("a rejected or skipped push is diagnosed but never raised", async () => {
  const rows = [];
  const rejecting = { enabled: () => true, push: () => Promise.reject(new Error("network down")) };
  assert.equal(createApprovalPendingNotifier({ resolve: () => rejecting, diagnostics: (row) => rows.push(row) })({}, { tool: "pwsh" }), true);
  await tick();
  assert.equal(rows.at(-1).ok, false);
  assert.equal(rows.at(-1).reason, "push-rejected");

  const disabledFacade = { enabled: () => true, push: () => Promise.resolve({ ok: false, delivered: [], skipped: ["(disabled)"], failed: [] }) };
  assert.equal(createApprovalPendingNotifier({ resolve: () => disabledFacade, diagnostics: (row) => rows.push(row) })({}, { tool: "pwsh" }), true);
  await tick();
  assert.deepEqual(rows.at(-1).skipped, ["(disabled)"]);
  assert.equal(rows.at(-1).ok, false);
});

test("the notification never carries an unvalidated tool reference", async () => {
  const { calls, facade } = recorder();
  createApprovalPendingNotifier({ resolve: () => facade })({}, { tool: "evil\u0000tool\ninjected", requestId: "../../etc/passwd" });
  await tick();
  const text = `${calls[0].message.title}${calls[0].message.content}`;
  // safeRef 只放行 [\w.:|/-]；其余取值回落为通用指代，绝不原样透传。
  assert.equal(text.includes("\u0000"), false);
  assert.equal(text.includes("../../etc/passwd"), false);
});
