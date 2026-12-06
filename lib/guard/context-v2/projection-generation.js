/**
 * Projection generation guard (plan §7.1). Host compaction/replacement means an older
 * message may have been replaced by a summary; mixing the replaced originals with the
 * new summary would present two contradictory "effective" histories at once.
 *
 * Pure shape check over already-effective messages: it reads no session events and
 * cannot prove that the adapter's replacement list is complete or genuine.
 */
const id = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 256;
const isCount = value => Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
const fail = () => { throw new TypeError('invalid_projection_generation'); };
const exact = (value, fields) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));

/** `messages` must already be the effective, de-duplicated projection the adapter built. */
export function guardProjectionGeneration({ projectionVersion, watermark, replacements = [], messages } = {}) {
  if (!id(projectionVersion) || !isCount(watermark) || !Array.isArray(replacements) || !Array.isArray(messages)) fail();
  const replacedBy = new Map();
  for (const replacement of replacements) {
    if (!exact(replacement, ['summaryId', 'replacedIds']) || !id(replacement.summaryId)
      || !Array.isArray(replacement.replacedIds) || replacement.replacedIds.length === 0 || !replacement.replacedIds.every(id)) fail();
    for (const replacedId of replacement.replacedIds) {
      if (replacedId === replacement.summaryId || replacedBy.has(replacedId)) fail();
      replacedBy.set(replacedId, replacement.summaryId);
    }
  }
  const present = new Map();
  const stale = [];
  for (const message of messages) {
    if (!message || typeof message !== 'object' || Array.isArray(message) || !id(message.id)
      || !id(message.projectionVersion) || present.has(message.id)) fail();
    present.set(message.id, message);
    if (message.projectionVersion !== projectionVersion) stale.push(message.id);
  }
  const kept = [], mixed = [];
  for (const [messageId, message] of present) {
    const summaryId = replacedBy.get(messageId);
    // A replaced original is only legal if its replacement summary is absent entirely;
    // carrying both would publish two versions of the same history.
    if (summaryId !== undefined && present.has(summaryId)) { mixed.push({ messageId, summaryId }); continue; }
    if (message.projectionVersion === projectionVersion) kept.push(message);
  }
  const missingSummaries = [...new Set(replacedBy.values())].filter(summaryId => !present.has(summaryId)
    && ![...present.keys()].some(messageId => replacedBy.get(messageId) === summaryId));
  const status = mixed.length > 0 ? 'mixed_generation' : stale.length > 0 ? 'stale_projection' : 'ok';
  return Object.freeze({
    status,
    messages: Object.freeze(status === 'ok' ? kept : []),
    stale: Object.freeze(stale),
    mixed: Object.freeze(mixed.map(entry => Object.freeze(entry))),
    missingSummaries: Object.freeze(missingSummaries),
  });
}
