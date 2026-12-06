import { ReviewContractError, validateReviewRequest } from '../contracts/review-v2.js';

/**
 * Assemble a Review v2 request from already-trusted parts (plan §7.1 "统一输入").
 *
 * This is a *structural* join: it copies source roles/order faithfully, echoes the
 * transcript coverage the selector reported, and then runs the authoritative
 * `validateReviewRequest`. It never authenticates, never reads host state, never
 * decides policy and never fills in a value the caller did not supply.
 */
const ROLE_BY_SOURCE = Object.freeze({ user: 'user', assistant: 'assistant', system: 'system', developer: 'developer', tool: 'tool' });

const fail = () => { throw new TypeError('invalid_review_assembly'); };

export function assembleReviewRequest({ identity, authority, action, selection, evidence = [], capabilities, budget } = {}) {
  if (!identity || typeof identity !== 'object' || !authority || typeof authority !== 'object'
    || !action || typeof action !== 'object' || !selection || typeof selection !== 'object'
    || !Array.isArray(evidence) || !capabilities || typeof capabilities !== 'object' || !budget || typeof budget !== 'object') fail();
  // A selector that could not fit the mandatory core is not an assembler input.
  if (selection.status !== 'selected') return Object.freeze({ ok: false, code: 'context_insufficient', reasons: Object.freeze(selection.coverage?.missing ?? []) });
  if (!Array.isArray(selection.messages) || selection.messages.length === 0) fail();
  const messages = selection.messages.map((message, index) => {
    const role = ROLE_BY_SOURCE[message?.sourceRole];
    if (role === undefined || typeof message.id !== 'string' || !Number.isSafeInteger(message.sequence) || message.sequence < 0) fail();
    if (typeof message.text !== 'string') fail();
    return {
      id: message.id,
      // The source role is carried as data; prompt-level separation stays a later concern.
      role,
      sourceRef: message.id,
      order: message.sequence,
      // `none` is the golden-vector convention for "this message belongs to no tool
      // group"; the field is required and must be non-empty, so it is never omitted.
      toolGroupRef: typeof message.toolCallId === 'string' ? message.toolCallId : 'none',
      authorizationAnchorRefs: [],
      summarySourceRefs: [],
    };
  });
  const omitted = Array.isArray(selection.coverage?.omitted) ? [...selection.coverage.omitted] : [];
  const truncated = Array.isArray(selection.coverage?.truncated) ? [...selection.coverage.truncated] : [];
  const request = {
    schemaVersion: 'review.v2',
    identity,
    authority,
    action,
    transcript: {
      projectionVersion: typeof selection.projectionVersion === 'string' ? selection.projectionVersion : (budget.projectionVersion ?? 'unstated'),
      watermark: String(selection.watermark ?? budget.transcriptWatermark ?? 'unstated'),
      messages,
      selected: messages.map(message => message.id),
      omitted,
      truncated,
      // Coverage never claims completeness the selector did not establish.
      coverage: { status: omitted.length === 0 && truncated.length === 0 ? 'complete' : 'partial',
        covered: messages.map(message => message.id), missing: [...omitted, ...truncated] },
    },
    evidence,
    capabilities,
    budget,
  };
  try {
    validateReviewRequest(request);
  } catch (error) {
    if (error instanceof ReviewContractError) return Object.freeze({ ok: false, code: error.code });
    throw error;
  }
  return Object.freeze({ ok: true, request });
}
