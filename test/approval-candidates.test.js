import assert from "node:assert/strict";
import test from "node:test";
import { POINT_SPECS } from "../lib/points/spec.js";
import { approvalOutcomeForCall } from "../lib/guard/listener.js";

const option = { dedupePointEvidence: true };

test("candidate route and skill projections keep exact choices and legacy defaults", () => {
  const spawn = { current: { provider: "p", model: "lead" }, routes: [{ provider: "p", model: "lead" }, { provider: "p", model: "cheap" }] };
  const liveSpawn = POINT_SPECS.spawnModel.build(spawn);
  const slimSpawn = POINT_SPECS.spawnModel.build(spawn, option);
  assert.deepEqual(slimSpawn.questions, liveSpawn.questions);
  assert.match(slimSpawn.questions.route.criteria.r0, /current route/);
  assert.ok(liveSpawn.state.candidates);
  assert.equal(slimSpawn.state.candidates, undefined);
  const skill = { requested: "one", candidates: [{ name: "one", description: "One synthetic skill" }, { name: "none", description: "A real skill name" }] };
  const liveSkill = POINT_SPECS.skillPick.build(skill);
  const slimSkill = POINT_SPECS.skillPick.build(skill, option);
  assert.deepEqual(slimSkill.questions, liveSkill.questions);
  assert.deepEqual(Object.keys(slimSkill.questions.best.criteria), ["one", "none", "__none__"]);
  assert.equal(slimSkill.state.candidates, undefined);
  const duplicate = { ...skill, candidates: [...skill.candidates, skill.candidates[0]] };
  assert.deepEqual(POINT_SPECS.skillPick.build(duplicate, option).state.candidates, ["one", "none", "one"]);
});

test("an id-less native event pair cannot prove approval", () => {
  const session = { snapshotEvents: () => [
    { seq: 1, type: "approval/asked", data: { callId: "fixture", toolName: "write" } },
    { seq: 2, type: "approval/decided", data: { outcome: "allowed-once" } },
  ] };
  assert.equal(approvalOutcomeForCall(session, "fixture", "write", 0), "unknown");
});
