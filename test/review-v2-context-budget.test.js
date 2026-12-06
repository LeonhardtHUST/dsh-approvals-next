import test from 'node:test';
import assert from 'node:assert/strict';
import { selectTranscriptGroups as select } from '../lib/guard/context-v2/projection.js';

const source = (id, sequence, role, extra = {}) => ({ id, sequence, role, sensitivity: 'public', text: `${id} 原文`, ...extra });
const group = (message, required = false, priority = 0) => ({ kind: 'message', required, priority, messages: [message] });
const chain = () => [
  group(source('constraint', 1, 'user'), true),
  { kind: 'tool_exchange', required: false, priority: 10, messages: [
    source('tool-call', 2, 'assistant', { toolCallId: 'c-1' }), source('tool-result', 4, 'tool', { toolCallId: 'c-1' }),
  ] },
  group(source('source-system', 3, 'system', { reasoning: 'private-reasoning' }), false, 4),
];
const budget = { maxMessages: 4, configuredTokens: 60, modelTokens: 80, outputReserve: 15, protocolOverhead: 5, maxBytes: 900 };
const meter = messages => ({ tokens: 8 + messages.length * 4, bytes: Buffer.byteLength(JSON.stringify({ messages, schema: { type: 'fixture' } })),
  tokenMethod: 'conservative_estimate' });

test('Context budgets count both halves of a tool exchange; included messages retain source chronology', () => {
  const small = select(chain(), { ...budget, maxMessages: 2 }, meter);
  assert.deepEqual(small.coverage, { selected: ['constraint', 'source-system'], omitted: ['tool-call', 'tool-result'], truncated: [] });
  const full = select(chain(), budget, meter);
  assert.deepEqual(full.messages.map(row => row.id), ['constraint', 'tool-call', 'source-system', 'tool-result']);
  assert.equal(full.messages[2].sourceRole, 'system');
  assert.equal(Object.hasOwn(full.messages[2], 'role'), false);
  assert.equal(JSON.stringify(full).includes('private-reasoning'), false);
  assert.deepEqual(full.measurement, meter(full.messages));
});

test('Mandatory source messages and full envelope must fit simultaneously', () => {
  for (const patch of [{ maxMessages: 0 }, { configuredTokens: 11 }, { modelTokens: 31 }, { maxBytes: 1 }]) {
    const outcome = select(chain(), { ...budget, ...patch }, meter);
    assert.equal(outcome.status, 'context_insufficient');
    assert.deepEqual(outcome.messages, []);
    assert.ok(outcome.coverage.omitted.includes('constraint'));
  }
  const outcome = select(chain(), { ...budget, maxBytes: meter([{}]).bytes + 120 }, meter);
  assert.equal(outcome.status, 'selected');
  assert.equal(outcome.messages[0].id, 'constraint');
  assert.ok(outcome.measurement.bytes <= meter([{}]).bytes + 120);
});

test('Malformed or sensitive source details cannot become optional or be aliased', () => {
  for (const mutate of [g => { g[1].messages.pop(); }, g => { g[1].messages[1].toolCallId = 'other'; },
    g => { g[1].messages[1].sequence = 0; }, g => { g[1].messages[0].sequence = 1; },
    g => { g[2].messages[0].id = 'constraint'; }, g => { g[2].messages[0].sensitivity = 'private'; }]) {
    const groups = chain(); mutate(groups);
    assert.throws(() => select(groups, budget, meter), { message: 'invalid_transcript_projection' });
  }
  assert.throws(() => select(chain(), budget, () => ({ tokens: 0, bytes: 0 })), { message: 'invalid_transcript_projection' });
});
