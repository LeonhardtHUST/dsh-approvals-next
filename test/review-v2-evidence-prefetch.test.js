import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPrefetchManifest as build } from '../lib/guard/evidence-v2/prefetch-manifest.js';

const node = (ref, deps = [], patch = {}) => ({ ref, parserVersion: 'fixture-parser-v1', parse: 'static', deps, ...patch });
const limits = { maxFiles: 4, maxBytes: 4096 };
const tree = () => [
  node('entry.js', [{ ref: 'lib.js', kind: 'static_import' }, { ref: 'plugin.js', kind: 'dynamic' },
    { ref: 'remote.js', kind: 'network' }, { ref: 'missing.js', kind: 'static_import' }]),
  node('lib.js', [{ ref: 'deep.js', kind: 'static_import' }]),
  node('deep.js'),
  node('plugin.js'),
  node('remote.js'),
];

test('Depth-1 prefetch records direct dependencies without following their own deps', () => {
  const manifest = build({ entryRef: 'entry.js', nodes: tree(), limits });
  assert.deepEqual(manifest.direct.map(record => record.ref), ['lib.js']);
  assert.deepEqual(manifest.direct[0], { ref: 'lib.js', parserVersion: 'fixture-parser-v1', parse: 'static', expanded: false, nestedDeps: 1 });
  assert.equal(manifest.direct.some(record => record.ref === 'deep.js'), false, 'depth 2 is never followed');
  assert.deepEqual(manifest.unknownEdges, [
    { ref: 'plugin.js', kind: 'dynamic', reason: 'not_statically_provable' },
    { ref: 'remote.js', kind: 'network', reason: 'not_statically_provable' },
    { ref: 'missing.js', kind: 'unresolved', reason: 'identity_not_resolved' },
  ]);
  assert.equal(manifest.coverage.status, 'partial');
  assert.ok(manifest.coverage.missing.includes('unknown_edges'));
});

test('An entry that cannot be statically parsed exposes no dependencies at all', () => {
  for (const parse of ['unparsed', 'not_attempted']) {
    const manifest = build({ entryRef: 'entry.js', nodes: [node('entry.js', [{ ref: 'lib.js', kind: 'static_import' }], { parse }), node('lib.js')], limits });
    assert.deepEqual(manifest.direct, []);
    assert.deepEqual(manifest.coverage.covered, []);
    assert.deepEqual(manifest.unknownEdges, [{ ref: 'entry.js', kind: 'dynamic', reason: `entry_${parse}` }]);
    assert.equal(manifest.coverage.status, 'partial');
    assert.ok(manifest.coverage.missing.includes('entry_static_parse'));
  }
  const unknownEntry = build({ entryRef: 'absent.js', nodes: [node('other.js')], limits });
  assert.equal(unknownEntry.entryParserVersion, null);
  assert.ok(unknownEntry.coverage.missing.includes('entry_identity'));
});

test('A fully static entry with no unknown edges can be complete', () => {
  const manifest = build({ entryRef: 'entry.js', limits, nodes: [node('entry.js', [{ ref: 'lib.js', kind: 'static_import' }]), node('lib.js')] });
  assert.equal(manifest.coverage.status, 'complete');
  assert.deepEqual(manifest.coverage.covered, ['entry.js', 'lib.js']);
  assert.deepEqual(manifest.coverage.missing, []);
});

test('Budgets truncate the manifest and are reported, never silently ignored', () => {
  const many = [node('entry.js', ['a.js', 'b.js', 'c.js', 'd.js', 'e.js'].map(ref => ({ ref, kind: 'static_import' }))),
    ...['a.js', 'b.js', 'c.js', 'd.js', 'e.js'].map(ref => node(ref))];
  const byFiles = build({ entryRef: 'entry.js', nodes: many, limits: { maxFiles: 2, maxBytes: 4096 } });
  assert.equal(byFiles.direct.length, 2);
  assert.equal(byFiles.omitted.every(item => item.kind === 'budget'), true);
  assert.equal(byFiles.coverage.status, 'partial');
  assert.ok(byFiles.coverage.missing.includes('budget'));
  const byBytes = build({ entryRef: 'entry.js', nodes: many, limits: { maxFiles: 99, maxBytes: 60 } });
  assert.ok(byBytes.direct.length < 5);
  assert.ok(byBytes.coverage.missing.includes('budget'));
  assert.ok(byBytes.bytes <= 60);
});

test('Malformed adapter parse results cannot smuggle a static claim', () => {
  for (const nodes of [
    [node('entry.js', [{ ref: 'a.js', kind: 'executed' }])],
    [node('entry.js', [{ ref: 'a.js', kind: 'static_import' }, { ref: 'a.js', kind: 'static_import' }])],
    [node('entry.js', [{ ref: '', kind: 'static_import' }])],
    [node('entry.js', [], { parse: 'assumed' })],
    [node('entry.js'), node('entry.js')],
    [node('entry.js', [], { extra: 1 })],
  ]) assert.throws(() => build({ entryRef: 'entry.js', nodes, limits }), { message: 'invalid_prefetch_input' });
  assert.throws(() => build({ entryRef: 'entry.js', nodes: tree(), limits: { maxFiles: 0, maxBytes: 10 } }), { message: 'invalid_prefetch_input' });
  assert.throws(() => build({ entryRef: 'entry.js', nodes: tree() }), { message: 'invalid_prefetch_input' });
});
