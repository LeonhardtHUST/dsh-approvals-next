import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EVIDENCE_CAPABILITIES, createCapabilityMatrix, describeCapabilityMatrix, requireCapability,
} from '../lib/guard/capability-matrix-v1.js';

const declarations = () => ({
  protocolVersion: 1,
  backends: [
    { ref: 'caller-fs', kind: 'local', capabilities: { inspect_path: 'available', read_file_range: 'available', inspect_script: 'unknown' } },
    { ref: 'no-network', kind: 'remote', capabilities: { fetch_reference: 'unavailable', inspect_env: 'available' } },
  ],
});

test('An explicitly available capability on a declared backend is usable', () => {
  const matrix = createCapabilityMatrix(declarations());
  assert.deepEqual(requireCapability(matrix, { backendRef: 'caller-fs', capability: 'read_file_range' }), { ok: true });
  assert.deepEqual(requireCapability(matrix, { backendRef: 'no-network', capability: 'inspect_env' }), { ok: true });
});

test('Unavailable, unknown and undeclared capabilities are three distinct refusals', () => {
  const matrix = createCapabilityMatrix(declarations());
  assert.deepEqual(requireCapability(matrix, { backendRef: 'caller-fs', capability: 'inspect_script' }), { ok: false, code: 'capability_unknown' });
  assert.deepEqual(requireCapability(matrix, { backendRef: 'no-network', capability: 'fetch_reference' }), { ok: false, code: 'capability_unavailable' });
  assert.deepEqual(requireCapability(matrix, { backendRef: 'caller-fs', capability: 'fetch_reference' }),
    { ok: false, code: 'capability_unknown' }, 'a capability outside the declaration is unknown, never assumed absent-and-fine');
  assert.deepEqual(requireCapability(matrix, { backendRef: 'other', capability: 'inspect_path' }), { ok: false, code: 'unknown_backend' });
});

test('Nothing is available by default and no capability is silently upgraded', () => {
  const minimal = createCapabilityMatrix({ protocolVersion: 1, backends: [{ ref: 'fs', kind: 'local', capabilities: { inspect_path: 'unknown' } }] });
  for (const capability of EVIDENCE_CAPABILITIES) {
    const result = requireCapability(minimal, { backendRef: 'fs', capability });
    assert.equal(result.ok, false, capability);
  }
  assert.equal(requireCapability(minimal, { backendRef: 'fs', capability: 'inspect_path' }).code, 'capability_unknown');
});

test('The audit view exposes only declared states, nothing executable', () => {
  const view = describeCapabilityMatrix(createCapabilityMatrix(declarations()));
  assert.deepEqual(view, {
    'caller-fs': { kind: 'local', capabilities: { inspect_path: 'available', read_file_range: 'available', inspect_script: 'unknown' } },
    'no-network': { kind: 'remote', capabilities: { fetch_reference: 'unavailable', inspect_env: 'available' } },
  });
  assert.equal(Object.isFrozen(view), true);
  assert.equal(Object.isFrozen(view['caller-fs'].capabilities), true);
});

test('Malformed declarations are rejected rather than repaired', () => {
  const bad = [
    {},
    { protocolVersion: 2, backends: declarations().backends },
    { protocolVersion: 1, backends: [] },
    { protocolVersion: 1, backends: [{ ref: '', kind: 'local', capabilities: { inspect_path: 'available' } }] },
    { protocolVersion: 1, backends: [{ ref: 'a', kind: 'cloud', capabilities: { inspect_path: 'available' } }] },
    { protocolVersion: 1, backends: [{ ref: 'a', kind: 'local', capabilities: {} }] },
    { protocolVersion: 1, backends: [{ ref: 'a', kind: 'local', capabilities: { inspect_path: 'yes' } }] },
    { protocolVersion: 1, backends: [{ ref: 'a', kind: 'local', capabilities: { teleport: 'available' } }] },
    { protocolVersion: 1, backends: [{ ref: 'a', kind: 'local', capabilities: { inspect_path: 'available' }, extra: 1 }] },
    { protocolVersion: 1, backends: [declarations().backends[0], declarations().backends[0]] },
  ];
  for (const input of bad) assert.throws(() => createCapabilityMatrix(input), { message: 'invalid_capability_matrix' });
  assert.throws(() => requireCapability(createCapabilityMatrix(declarations()), { backendRef: 'caller-fs', capability: 'teleport' }),
    { message: 'invalid_capability_matrix' });
  assert.throws(() => describeCapabilityMatrix(null), { message: 'invalid_capability_matrix' });
});

// ---------- 旧版布尔声明的兼容读取 ----------

test('Legacy booleans upgrade without ever promoting anything to available', async () => {
  const { upgradeLegacyCapabilityDeclarations } = await import('../lib/guard/capability-matrix-v1.js');
  const result = upgradeLegacyCapabilityDeclarations({ backends: [
    { ref: 'fs', kind: 'local', capabilities: { inspect_path: true, read_file_range: false } },
  ] });
  assert.equal(result.lossy, true);
  assert.deepEqual(result.upgraded, [
    { backendRef: 'fs', capability: 'inspect_path', from: true, to: 'available' },
    { backendRef: 'fs', capability: 'read_file_range', from: false, to: 'unavailable' },
  ]);
  assert.equal(requireCapability(result.matrix, { backendRef: 'fs', capability: 'inspect_path' }).ok, true);
  assert.equal(requireCapability(result.matrix, { backendRef: 'fs', capability: 'read_file_range' }).code, 'capability_unavailable');
  assert.equal(requireCapability(result.matrix, { backendRef: 'fs', capability: 'inspect_env' }).code, 'capability_unknown',
    'an undeclared capability stays unknown after the upgrade');
});

test('A boolean `false` is never upgraded to available and malformed declarations fail', async () => {
  const { upgradeLegacyCapabilityDeclarations } = await import('../lib/guard/capability-matrix-v1.js');
  const allFalse = upgradeLegacyCapabilityDeclarations({ backends: [{ ref: 'x', kind: 'local',
    capabilities: Object.fromEntries(EVIDENCE_CAPABILITIES.map(capability => [capability, false])) }] });
  for (const capability of EVIDENCE_CAPABILITIES) {
    assert.equal(requireCapability(allFalse.matrix, { backendRef: 'x', capability }).ok, false, capability);
  }
  for (const bad of [{}, { backends: [] }, { backends: [{ ref: 'x', kind: 'local', capabilities: { inspect_path: 'true' } }] },
    { backends: [{ ref: 'x', kind: 'local', capabilities: { teleport: true } }] },
    { backends: [{ ref: 'x', kind: 'cloud', capabilities: { inspect_path: true } }] }]) {
    assert.throws(() => upgradeLegacyCapabilityDeclarations(bad), { message: 'invalid_capability_matrix' });
  }
});
