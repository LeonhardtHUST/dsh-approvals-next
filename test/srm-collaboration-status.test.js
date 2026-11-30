import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { describeSrmCollaboration } from '../lib/srm-collaboration-status.js';

const { base, scenarios } = JSON.parse(await readFile(new URL('fixtures/srm-collaboration-v1.json', import.meta.url), 'utf8'));

test('SRM candidate handshake fixture never changes DE policy, even when both are configured to enforce', () => {
  for (const { case: name, local, peer, peerAbsent, expect } of scenarios) {
    const status = describeSrmCollaboration({ ...base, ...local }, peerAbsent ? undefined : { ...base, ...peer });
    assert.equal(status.state, expect, name);
    assert.equal(status.shortcutActive, false, name);
  }
});

test('candidate 1.1 runtime diagnostics are optional and never grant policy authority', async () => {
  const { base: v11, runtime, scenarios: rows } = JSON.parse(await readFile(new URL('fixtures/srm-runtime-diagnostics-v1.1.json', import.meta.url), 'utf8'));
  for (const { name, local, peer, extension, absent, project, state } of rows) {
    const value = describeSrmCollaboration({ ...v11, ...local }, absent ? undefined : { ...v11, ...peer, runtimeDiagnostics: { ...runtime, ...extension } });
    assert.equal(value.state, state, name);
    assert.equal(value.shortcutActive, false, name);
    assert.deepEqual(value.peerRuntime, project ? runtime : undefined, name);
  }
  const unreadable = describeSrmCollaboration(v11, { ...v11, get runtimeDiagnostics() { throw new Error('not public'); } });
  assert.equal(unreadable.state, 'mode-off');
  assert.equal(unreadable.peerRuntime, undefined);
});

test('DE reads collaboration data without executing fields, proxy traps, or custom iterators', async () => {
  const { base: v11, runtime } = JSON.parse(await readFile(new URL('fixtures/srm-runtime-diagnostics-v1.1.json', import.meta.url), 'utf8'));
  let called = 0;
  const accessor = { ...base, get enabled() { called++; return true; } };
  const proxy = new Proxy(base, { get(target, key) { called++; return Reflect.get(target, key); },
    getOwnPropertyDescriptor(target, key) { called++; return Reflect.getOwnPropertyDescriptor(target, key); } });
  for (const peer of [accessor, proxy, Object.create(base)]) {
    assert.deepEqual(describeSrmCollaboration(base, peer), { state: 'peer-unavailable', shortcutActive: false });
  }
  const providers = [...base.providers];
  Object.defineProperty(providers, Symbol.iterator, { value: () => { called++; throw new Error('private fixture'); } });
  assert.equal(describeSrmCollaboration(base, { ...base, providers }).state, 'candidate-only');
  Object.defineProperty(providers, 0, { get() { called++; return base.providers[0]; } });
  assert.equal(describeSrmCollaboration(base, { ...base, providers }).state, 'peer-unavailable');
  for (const peer of [{ ...v11, get runtimeDiagnostics() { called++; return runtime; } },
    { ...v11, runtimeDiagnostics: { ...runtime, get shell() { called++; return runtime.shell; } } }]) {
    const result = describeSrmCollaboration(v11, peer);
    assert.equal(result.state, 'mode-off');
    assert.equal(result.peerRuntime, undefined);
    assert.equal(result.shortcutActive, false);
  }
  assert.equal(called, 0);
});

test('SRM peer status is recomputed after disappearance, replacement, or bad capability payload', () => {
  assert.equal(describeSrmCollaboration(base, base).state, 'candidate-only');
  assert.equal(describeSrmCollaboration(base, undefined).state, 'no-active-peer');
  assert.equal(describeSrmCollaboration(base, { ...base, mode: 'observe', generation: 'reloaded' }).state, 'observe-only');
  assert.equal(describeSrmCollaboration(base, { ...base, providers: Array(1) }).state, 'peer-unavailable');
  assert.equal(describeSrmCollaboration(base, { get major() { throw new Error('fixture'); } }).state, 'peer-unavailable');
});
