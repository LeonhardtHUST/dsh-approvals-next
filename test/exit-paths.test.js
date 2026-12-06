import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EXIT_PATHS, scanExitPaths } from '../lib/guard/exit-paths.js';

const listener = readFileSync(new URL('../lib/guard/listener.js', import.meta.url), 'utf8');
const scan = scanExitPaths(listener);

test('Every guard early exit is registered and every registration is still reachable', () => {
  assert.deepEqual(scan.unregistered, [], 'an unregistered finish() site must be added to EXIT_PATHS with its validator');
  const observed = new Set(scan.sites.map(site => site.id));
  assert.deepEqual(scan.registered.filter(id => !observed.has(id)), [], 'a registry entry without a live call site is stale');
  assert.ok(scan.sites.length >= 15, `expected the known exit sites, saw ${scan.sites.length}`);
});

test('Each registered exit names its kind, trigger and applicable validator', () => {
  const ids = EXIT_PATHS.map(entry => entry.id);
  assert.equal(new Set(ids).size, ids.length, 'ids must be unique');
  for (const entry of EXIT_PATHS) {
    for (const field of ['id', 'kind', 'when', 'validator', 'source']) {
      assert.equal(typeof entry[field], 'string', `${entry.id}.${field}`);
      assert.ok(entry[field].trim() !== '', `${entry.id}.${field}`);
    }
    assert.match(entry.kind, /^(delegate|deny|ask|cancel)(\|(delegate|deny|ask|cancel))*$/);
  }
  assert.equal(Object.isFrozen(EXIT_PATHS), true);
});

test('The scan is static only: it reports line numbers and never executes the file', () => {
  const synthetic = [
    'const finish = async (rawAction) => rawAction;',
    'return finish({ kind: "delegate", reason: "outside-workspace-defer-to-host" });',
    'return finish({ kind: "deny", reason: "brand-new-unregistered-reason" });',
  ].join('\n');
  const result = scanExitPaths(synthetic);
  assert.deepEqual(result.sites, [{ line: 2, id: 'outside-workspace-defer-to-host' }]);
  assert.equal(result.unregistered.length, 1);
  assert.equal(result.unregistered[0].line, 3);
  assert.match(result.unregistered[0].snippet, /brand-new-unregistered-reason/);
  assert.throws(() => scanExitPaths(7), { message: 'invalid_source' });
});

test('Comment mentions and the definition itself are not treated as exits', () => {
  const synthetic = [
    '// 否则 finish() 会把这次调用记成「本地规则」',
    'const finish = async (rawAction, degradedReason) => {',
    '  return rawAction;',
    '};',
  ].join('\n');
  const result = scanExitPaths(synthetic);
  assert.deepEqual(result.sites, []);
  assert.deepEqual(result.unregistered, []);
});
