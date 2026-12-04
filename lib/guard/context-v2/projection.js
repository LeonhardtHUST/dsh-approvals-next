/** Select from an already effective, public/redacted Host projection. No Host or model calls. */
const count = n => Number.isSafeInteger(n) && n >= 0;
const id = value => typeof value === 'string' && value.trim() !== '' && value.length <= 256;
const kinds = ['message', 'tool_exchange'];
const roles = ['user', 'system', 'developer', 'assistant', 'tool'];
const fail = () => { throw new TypeError('invalid_transcript_projection'); };

/**
 * Adapter inputs: disjoint atomic groups in effective chronology, a required-core flag,
 * and optional-history priority. measure() is the trusted full-envelope serializer/meter.
 * All text remains data, never promoted to the reviewer's instruction roles.
 */
export function selectTranscriptGroups(groups, budget, measure) {
  if (!Array.isArray(groups) || typeof measure !== 'function' || !budget
    || !['maxMessages', 'maxBytes', 'configuredTokens', 'modelTokens', 'outputReserve', 'protocolOverhead'].every(k => count(budget[k]))) fail();
  const tokenLimit = Math.min(budget.configuredTokens, budget.modelTokens - budget.outputReserve - budget.protocolOverhead);
  const ids = new Set(), calls = new Set(), sequences = new Set();
  const normalized = Array.from(groups, (group, index) => {
    if (!group || typeof group.required !== 'boolean' || !count(group.priority) || !kinds.includes(group.kind)
      || !Array.isArray(group.messages) || group.messages.length !== (group.kind === 'message' ? 1 : 2)) fail();
    const messages = Array.from(group.messages, message => {
      if (!message || !id(message.id) || !count(message.sequence) || sequences.has(message.sequence) || ids.has(message.id)
        || !roles.includes(message.role) || !['public', 'redacted'].includes(message.sensitivity)
        || typeof message.text !== 'string') fail();
      ids.add(message.id);
      sequences.add(message.sequence);
      return Object.freeze({ id: message.id, sequence: message.sequence, sourceRole: message.role,
        sensitivity: message.sensitivity, text: message.text,
        ...(group.kind === 'tool_exchange' ? { toolCallId: message.toolCallId } : {}) });
    });
    if (group.kind === 'tool_exchange') {
      const [request, result] = messages;
      if (request.sourceRole !== 'assistant' || result.sourceRole !== 'tool' || request.sequence >= result.sequence || !id(request.toolCallId)
        || request.toolCallId !== result.toolCallId || calls.has(request.toolCallId)) fail();
      calls.add(request.toolCallId);
    } else if (messages[0].sourceRole === 'tool' || Object.hasOwn(group.messages[0], 'toolCallId')) fail();
    return { index, required: group.required, priority: group.priority, messages };
  });
  const selected = new Set(normalized.filter(group => group.required).map(group => group.index));
  const read = () => Object.freeze(normalized.filter(group => selected.has(group.index))
    .flatMap(group => group.messages).sort((a, b) => a.sequence - b.sequence));
  let measurement;
  const coverage = messages => {
    const included = new Set(messages.map(message => message.id));
    return { selected: [...included], omitted: [...ids].filter(value => !included.has(value)), truncated: [] };
  };
  const fits = messages => {
    if (messages.length > budget.maxMessages || tokenLimit < 0) return false;
    const measured = measure(messages);
    if (!measured || !count(measured.tokens) || !count(measured.bytes)
      || !['tokenizer', 'conservative_estimate'].includes(measured.tokenMethod)) fail();
    if (measured.tokens > tokenLimit || measured.bytes > budget.maxBytes) return false;
    measurement = { tokens: measured.tokens, bytes: measured.bytes, tokenMethod: measured.tokenMethod };
    return true;
  };
  if (!fits(read())) return { status: 'context_insufficient', messages: [], coverage: coverage([]) };
  for (const group of normalized.filter(group => !group.required).sort((a, b) => b.priority - a.priority || a.index - b.index)) {
    selected.add(group.index);
    if (!fits(read())) selected.delete(group.index);
  }
  const messages = read();
  return { status: 'selected', messages, measurement, coverage: coverage(messages) };
}
