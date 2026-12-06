import test from 'node:test';
import assert from 'node:assert/strict';
import { EXIT_PATHS } from '../lib/guard/exit-paths.js';
import { EXIT_PATH_TABLE, exitPathOf } from '../lib/guard/exit-path-trace.js';

const ids = new Set(EXIT_PATHS.map(entry => entry.id));

test('Every traced reason maps to a registered exit id', () => {
  for (const [reason, id] of Object.entries(EXIT_PATH_TABLE)) {
    assert.ok(ids.has(id), `${reason} -> ${id} is not a registered exit`);
    assert.equal(exitPathOf(reason, 'delegate'), id === 'review-cancelled-direct' ? null : id);
  }
});

test('A cancel reason is only an exit when the action really is a cancel', () => {
  assert.equal(exitPathOf('review-cancelled', 'cancel'), 'review-cancelled-direct');
  assert.equal(exitPathOf('review-cancelled', 'deny'), null, 'a deny is not the cancel exit');
  assert.equal(exitPathOf('review-timeout', 'deny'), 'interrupted-review');
});

test('Unknown or hostile reasons stay unannotated instead of throwing', () => {
  for (const reason of ['model-material-risk', '', 'toString', '__proto__', 'constructor', undefined, null, 7, {}]) {
    assert.equal(exitPathOf(reason, 'delegate'), null, String(reason));
  }
  assert.equal(exitPathOf('hasOwnProperty', 'deny'), null);
});

test('The table only references ids that exist, and is frozen', () => {
  assert.equal(Object.isFrozen(EXIT_PATH_TABLE), true);
  for (const id of Object.values(EXIT_PATH_TABLE)) assert.ok(ids.has(id));
  // Documented gap: some registered exits are produced indirectly (policy/cache/model
  // paths) and are intentionally not guessed from a reason string alone.
  const unmapped = [...ids].filter(id => !Object.values(EXIT_PATH_TABLE).includes(id));
  assert.ok(unmapped.length > 0, 'indirect exits remain static-only by design');
  assert.ok(unmapped.every(id => typeof id === 'string'));
});
