import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EVIDENCE_LIMITS, chargeAll, chargeEvidence, createEvidenceLimits, emptyEvidenceUsage,
} from '../lib/guard/evidence-v2/budget.js';

const limits = createEvidenceLimits();
const charge = (usage, value) => chargeEvidence(usage, value, limits);

test('Default quotas match the plan starting points and are frozen', () => {
  assert.deepEqual({ ...DEFAULT_EVIDENCE_LIMITS }, {
    backendOps: 32, dirEntries: 128, symlinkHops: 8, astNodes: 50_000, fileBytesPerFile: 65_536,
    networkRequests: 6, networkBytesPerItem: 131_072, evidenceBytes: 262_144, protocolBytes: 32_768,
  });
  assert.equal(Object.isFrozen(DEFAULT_EVIDENCE_LIMITS), true);
  assert.deepEqual(emptyEvidenceUsage(), { backendOps: 0, dirEntries: 0, symlinkHops: 0, astNodes: 0,
    networkRequests: 0, networkBytes: 0, evidenceBytes: 0, protocolBytes: 0, files: {} });
});

test('Quotas may be lowered freely but raising one requires an explicit opt-in', () => {
  assert.equal(createEvidenceLimits({ backendOps: 4 }).backendOps, 4);
  assert.throws(() => createEvidenceLimits({ backendOps: 33 }), { message: 'invalid_evidence_charge' });
  assert.equal(createEvidenceLimits({ backendOps: 64 }, { allowRaise: true }).backendOps, 64);
  for (const bad of [{ backendOps: 0 }, { backendOps: 1.5 }, { unknownQuota: 1 }, { backendOps: -1 }])
    assert.throws(() => createEvidenceLimits(bad), { message: 'invalid_evidence_charge' });
});

test('A charge that would exceed any sub-quota is rejected without partial counting', () => {
  const usage = emptyEvidenceUsage();
  let current = usage;
  for (let index = 0; index < DEFAULT_EVIDENCE_LIMITS.backendOps; index += 1) {
    const result = charge(current, { kind: 'backend_op' });
    assert.equal(result.ok, true);
    current = result.usage;
  }
  const exhausted = charge(current, { kind: 'backend_op' });
  assert.deepEqual(exhausted, { ok: false, exhausted: 'backendOps' });
  assert.equal(current.backendOps, DEFAULT_EVIDENCE_LIMITS.backendOps, 'the rejected charge changed nothing');
});

test('Per-file bytes are accounted separately from the global evidence budget', () => {
  let usage = emptyEvidenceUsage();
  const perFile = DEFAULT_EVIDENCE_LIMITS.fileBytesPerFile;
  usage = charge(usage, { kind: 'file_bytes', fileKey: 'a.js', amount: perFile }).usage;
  assert.deepEqual(charge(usage, { kind: 'file_bytes', fileKey: 'a.js', amount: 1 }), { ok: false, exhausted: 'fileBytesPerFile' });
  assert.equal(charge(usage, { kind: 'file_bytes', fileKey: 'b.js', amount: perFile }).ok, true, 'a second file has its own quota');
  assert.equal(usage.evidenceBytes, 0, 'file bytes do not silently consume the evidence budget');
});

test('Global evidence and protocol budgets are enforced independently', () => {
  const usage = charge(emptyEvidenceUsage(), { kind: 'evidence_bytes', amount: DEFAULT_EVIDENCE_LIMITS.evidenceBytes }).usage;
  assert.deepEqual(charge(usage, { kind: 'evidence_bytes', amount: 1 }), { ok: false, exhausted: 'evidenceBytes' });
  assert.equal(charge(usage, { kind: 'protocol_bytes', amount: 1 }).ok, true);
  const protocol = charge(emptyEvidenceUsage(), { kind: 'protocol_bytes', amount: DEFAULT_EVIDENCE_LIMITS.protocolBytes }).usage;
  assert.deepEqual(charge(protocol, { kind: 'protocol_bytes', amount: 1 }), { ok: false, exhausted: 'protocolBytes' });
});

test('Directory entries, symlink hops, AST nodes and network limits stop exactly at the quota', () => {
  const cases = [
    ['dir_entries', 'dirEntries', DEFAULT_EVIDENCE_LIMITS.dirEntries],
    ['symlink_hop', 'symlinkHops', DEFAULT_EVIDENCE_LIMITS.symlinkHops],
    ['ast_nodes', 'astNodes', DEFAULT_EVIDENCE_LIMITS.astNodes],
    ['network_request', 'networkRequests', DEFAULT_EVIDENCE_LIMITS.networkRequests],
    ['network_bytes', 'networkBytes', DEFAULT_EVIDENCE_LIMITS.networkBytesPerItem],
  ];
  for (const [kind, counter, limit] of cases) {
    const full = charge(emptyEvidenceUsage(), { kind, amount: limit }).usage;
    assert.equal(full[counter], limit, kind);
    assert.deepEqual(charge(full, { kind, amount: 1 }), { ok: false, exhausted: counter }, kind);
  }
});

test('chargeAll stops at the first exhausted quota and keeps earlier accounting', () => {
  const result = chargeAll(emptyEvidenceUsage(), [{ kind: 'backend_op' }, { kind: 'dir_entries', amount: 1000 }], limits);
  assert.deepEqual(result, { ok: false, exhausted: 'dirEntries' });
  const ok = chargeAll(emptyEvidenceUsage(), [{ kind: 'backend_op' }, { kind: 'dir_entries', amount: 8 }], limits);
  assert.equal(ok.ok, true);
  assert.deepEqual({ ops: ok.usage.backendOps, entries: ok.usage.dirEntries }, { ops: 1, entries: 8 });
});

test('Malformed charges are rejected instead of coerced', () => {
  for (const bad of [{}, { kind: 'unknown' }, { kind: 7 }, { kind: 'dir_entries', amount: 0 },
    { kind: 'dir_entries', amount: -1 }, { kind: 'file_bytes', amount: 1 },
    { kind: 'file_bytes', fileKey: '', amount: 1 }, { kind: 'backend_op', fileKey: 'x' },
    { kind: 'backend_op', extra: 1 }, { kind: 'backend_op', amount: 0 }, { kind: 'backend_op', amount: 1.5 }]) {
    assert.throws(() => charge(emptyEvidenceUsage(), bad), { message: 'invalid_evidence_charge' });
  }
  assert.throws(() => chargeAll(emptyEvidenceUsage(), 'nope', limits), { message: 'invalid_evidence_charge' });
});
