import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { InFlight } from "../lib/in-flight.js";

test("one waiter cancels without aborting another or repeating a score", async () => {
  const pool = new InFlight();
  const a = new AbortController();
  let runs = 0;
  let finish;
  const start = (signal) => {
    runs += 1;
    assert.equal(signal.aborted, false);
    return new Promise((resolve) => { finish = resolve; });
  };
  const left = pool.run({ key: "fixture", start, signal: a.signal });
  const right = pool.run({ key: "fixture", start });
  const cancelled = assert.rejects(left, { name: "AbortError" });
  a.abort();
  await cancelled;
  assert.equal(runs, 1);
  finish({ score: 0.5 });
  assert.deepEqual(await right, { score: 0.5 });
  assert.equal(pool.size, 0);
});

test("all waiters cancel and a late result cannot retire a new operation", async () => {
  const pool = new InFlight();
  const cancel = new AbortController();
  let producer;
  let late;
  const left = pool.run({ key: "fixture", signal: cancel.signal, start: (signal) => {
    producer = signal;
    return new Promise((resolve) => { late = resolve; });
  } });
  await Promise.resolve();
  const observed = assert.rejects(left, { name: "AbortError" });
  cancel.abort();
  await observed;
  assert.equal(producer.aborted, true);
  assert.equal(pool.size, 0);
  let finish;
  const right = pool.run({ key: "fixture", start: () => new Promise((resolve) => { finish = resolve; }) });
  late("old");
  await Promise.resolve();
  assert.equal(pool.size, 1);
  finish("new");
  assert.equal(await right, "new");
  assert.equal(pool.size, 0);
});

test("join cannot extend the original deadline, and errors are never reused", async () => {
  const pool = new InFlight();
  const start = (signal) => pause(1000, "late", { signal });
  const first = pool.run({ key: "fixture", start, timeoutMs: 12 });
  const second = pool.run({ key: "fixture", start, timeoutMs: 1000 });
  await Promise.all([assert.rejects(first, { name: "TimeoutError" }), assert.rejects(second, { name: "TimeoutError" })]);
  assert.equal(pool.size, 0);
  await assert.rejects(pool.run({ key: "fixture", start: () => { throw new Error("fixture failure"); } }), /fixture failure/);
  assert.equal(await pool.run({ key: "fixture", start: () => "fresh" }), "fresh");
});
