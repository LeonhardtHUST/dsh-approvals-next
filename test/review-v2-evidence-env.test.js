import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEnvProjection as project } from '../lib/guard/evidence-v2/env-projection.js';

const allowlist = ['NODE_ENV', 'TZ', 'CI', 'DATABASE_URL', 'AWS_SECRET_ACCESS_KEY'];
const base = requested => ({ requested, allowlist, observations: [] });
const observation = (name, present, category, value) => (value === undefined
  ? { name, present, category } : { name, present, category, value });

test('A value is emitted only for an explicitly requested public key', () => {
  const result = project({
    ...base(['NODE_ENV', 'TZ']),
    observations: [observation('NODE_ENV', true, 'public', 'test'), observation('TZ', true, 'public', 'Asia/Shanghai'),
      observation('DATABASE_URL', true, 'sensitive', undefined), observation('CI', true, 'public', 'true')],
  });
  assert.deepEqual(result.entries, [
    { name: 'NODE_ENV', present: true, category: 'public', value: 'test' },
    { name: 'TZ', present: true, category: 'public', value: 'Asia/Shanghai' },
    { name: 'DATABASE_URL', present: true, category: 'sensitive' },
    { name: 'CI', present: true, category: 'public' },
  ]);
  assert.equal(JSON.stringify(result).includes('Asia/Shanghai'), true);
  assert.equal(JSON.stringify(result).includes('DATABASE_URL='), false);
  assert.equal(result.coverage.status, 'complete');
});

test('Sensitive and secret categories expose presence only, even when requested', () => {
  const result = project({
    ...base(['DATABASE_URL', 'AWS_SECRET_ACCESS_KEY']),
    observations: [observation('DATABASE_URL', true, 'sensitive'), observation('AWS_SECRET_ACCESS_KEY', false, 'secret')],
  });
  assert.deepEqual(result.entries, [
    { name: 'DATABASE_URL', present: true, category: 'sensitive' },
    { name: 'AWS_SECRET_ACCESS_KEY', present: false, category: 'secret' },
  ]);
  assert.equal(Object.hasOwn(result.entries[0], 'value'), false);
});

test('An adapter bug that attaches a value to a non-public key is rejected loudly', () => {
  for (const category of ['sensitive', 'secret']) {
    assert.throws(() => project({ ...base(['DATABASE_URL']),
      observations: [observation('DATABASE_URL', true, category, 'postgres://leak')] }), { message: 'invalid_env_observation' });
  }
});

test('Requesting a key outside the allow-list fails closed instead of reporting it', () => {
  assert.throws(() => project({ ...base(['PATH']), observations: [] }), { message: 'invalid_env_observation' });
  assert.throws(() => project({ ...base(['NODE_ENV', 'NODE_ENV']), observations: [] }), { message: 'invalid_env_observation' });
  assert.throws(() => project({ ...base([]), allowlist: [], observations: [] }), { message: 'invalid_env_observation' });
});

test('Only observed keys appear; the whole environment is never dumped', () => {
  const result = project({ ...base(['NODE_ENV']),
    observations: [observation('NODE_ENV', true, 'public', 'test'), observation('UNRELATED_TOKEN', true, 'secret')] });
  assert.deepEqual(result.entries.map(entry => entry.name), ['NODE_ENV', 'UNRELATED_TOKEN']);
  assert.equal(result.entries.every(entry => Object.hasOwn(entry, 'value') ? entry.name === 'NODE_ENV' : true), true);
  assert.equal(Object.hasOwn(result, 'env'), false);
});

test('Key budget truncates and reports partial coverage, keeping earlier entries intact', () => {
  const observations = ['A', 'B', 'C'].map((name, index) => observation(name, true, 'public', `v${index}`));
  const result = project({ requested: [], allowlist: ['A', 'B', 'C'], observations, maxKeys: 2 });
  assert.deepEqual(result.entries.map(entry => entry.name), ['A', 'B']);
  assert.deepEqual(result.coverage, { status: 'partial', missing: ['max_keys'] });
  const strict = project({ requested: [], allowlist: ['A', 'B', 'C'], observations, maxKeys: 3 });
  assert.equal(strict.coverage.status, 'complete');
});

test('Malformed observation shapes are rejected rather than coerced', () => {
  const bad = [
    [{ name: 'A', present: 'yes', category: 'public' }],
    [{ name: 'A', present: true, category: 'Public' }],
    [{ name: '', present: true, category: 'public' }],
    [{ name: 'A', present: true }],
    [{ name: 'A', present: true, category: 'public', extra: 1 }],
    [{ name: 'A', present: true, category: 'public', value: 5 }],
  ];
  for (const observations of bad)
    assert.throws(() => project({ requested: [], allowlist: ['A'], observations }), { message: 'invalid_env_observation' });
  assert.throws(() => project({ requested: [], allowlist: ['A'], observations: [{ name: 'A', present: true, category: 'public' }, { name: 'A', present: true, category: 'public' }] }), { message: 'invalid_env_observation' });
  assert.throws(() => project({ requested: [], allowlist: ['A'], observations: [], maxKeys: 0 }), { message: 'invalid_env_observation' });
});
