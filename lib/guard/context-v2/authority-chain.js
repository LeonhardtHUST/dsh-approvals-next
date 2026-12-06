/**
 * Declarative authority-chain classification. Pure function over facts a trusted
 * Host adapter has already observed: it never authenticates, never reads events,
 * never widens scope and never issues a grant.
 *
 * A delegation is only proven by host spawn-call + activation evidence. A message
 * forwarded from a sibling keeps the ordinary `message_forward` edge and cannot
 * become a delegation edge, so it cannot extend scope to the receiving child.
 */
const id = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 256;
const nat = value => Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
const exact = (value, fields) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const fail = () => { throw new TypeError('invalid_authority_chain'); };
const levelFields = ['sessionRef', 'parentSessionRef', 'edge', 'spawnCallRef', 'activationRef', 'rootUserEventRef',
  'scopeRefs', 'restrictionRefs', 'observedAt'];
const edges = ['root', 'spawn_activation', 'message_forward', 'unknown'];
const refList = value => Array.isArray(value) && value.every(id) && new Set(value).size === value.length;

function readChain(chain) {
  if (!exact(chain, ['authorityEpoch', 'levels', 'revocations']) || !id(chain.authorityEpoch)
    || !Array.isArray(chain.levels) || chain.levels.length === 0 || chain.levels.length > 32
    || !Array.isArray(chain.revocations)) fail();
  const seen = new Set();
  let previousObservedAt = -1, previousSession = null;
  const levels = chain.levels.map((level, index) => {
    if (!exact(level, levelFields) || !id(level.sessionRef) || seen.has(level.sessionRef)
      || !edges.includes(level.edge) || !refList(level.scopeRefs) || !refList(level.restrictionRefs)
      || !nat(level.observedAt) || level.observedAt < previousObservedAt) fail();
    seen.add(level.sessionRef);
    previousObservedAt = level.observedAt;
    if (index === 0) {
      if (level.edge !== 'root' || level.parentSessionRef !== null || level.spawnCallRef !== null
        || level.activationRef !== null || !id(level.rootUserEventRef)) fail();
    } else {
      // A later level must name the immediately preceding session and carry a real
      // edge; forward-only evidence is accepted as a fact but not as delegation.
      if (level.parentSessionRef !== previousSession || level.rootUserEventRef !== null) fail();
      if (level.edge === 'spawn_activation' ? !(id(level.spawnCallRef) && id(level.activationRef))
        : !(level.spawnCallRef === null && level.activationRef === null)) fail();
    }
    previousSession = level.sessionRef;
    return { ...level, edge: index === 0 ? null : level.edge };
  });
  const revocations = chain.revocations.map((revocation) => {
    if (!exact(revocation, ['ref', 'targetSessionRef', 'observedAt']) || !id(revocation.ref)
      || !id(revocation.targetSessionRef) || !nat(revocation.observedAt)) fail();
    return { ...revocation };
  });
  return { authorityEpoch: chain.authorityEpoch, levels, revocations };
}

function intersect(current, next) {
  if (current === null) return [...next];
  return current.filter(ref => next.includes(ref));
}

export function classifyAuthorityChain(chain, { expectedAuthorityEpoch } = {}) {
  if (expectedAuthorityEpoch !== undefined && !id(expectedAuthorityEpoch)) fail();
  const read = readChain(chain);
  if (expectedAuthorityEpoch !== undefined && read.authorityEpoch !== expectedAuthorityEpoch) {
    return Object.freeze({ status: 'stale_epoch' });
  }
  const revocations = new Map(read.revocations.map(revocation => [revocation.targetSessionRef, revocation.ref]));
  for (const level of read.levels) {
    if (revocations.has(level.sessionRef)) {
      return Object.freeze({ status: 'revoked', authorityEpoch: read.authorityEpoch, revokedBy: revocations.get(level.sessionRef) });
    }
  }
  const delegated = read.levels.slice(1);
  const provenDelegation = delegated.every(level => level.edge === 'spawn_activation');
  const scopeUnknown = read.levels.some(level => level.scopeRefs.length === 0);
  const restrictions = new Set();
  // The root bounds every descendant: an undeclared root scope can never be filled
  // by a child's claim, so descendants start from an empty (not open) base.
  let scopeRefs = read.levels[0].scopeRefs.length === 0 ? [] : [...read.levels[0].scopeRefs];
  for (const level of read.levels) {
    if (level !== read.levels[0] && level.scopeRefs.length > 0) scopeRefs = intersect(scopeRefs, level.scopeRefs);
    for (const ref of level.restrictionRefs) restrictions.add(ref);
  }
  const scope = Object.freeze([...scopeRefs]);
  const coverage = {
    status: provenDelegation && !scopeUnknown && scope.length > 0 ? 'complete' : 'partial',
    covered: [...scope, ...restrictions],
    missing: [
      ...(provenDelegation ? [] : ['spawn_call_or_activation']),
      ...(scopeUnknown ? ['scope_declaration'] : []),
      ...(scope.length > 0 ? [] : ['non_empty_scope']),
    ],
  };
  return Object.freeze({
    status: coverage.status === 'complete' ? 'verified' : 'unverified_scope',
    authorityEpoch: read.authorityEpoch,
    scopeRefs: scope,
    restrictionRefs: Object.freeze([...restrictions]),
    // Origin is verified only because the adapter supplied a host user event; the
    // content of that event is never treated as authority by this function.
    provenance: Object.freeze({ origin: 'verified', content: 'unknown', scope: coverage.status === 'complete' ? 'verified' : 'unverified' }),
    coverage: Object.freeze({ ...coverage, covered: Object.freeze(coverage.covered), missing: Object.freeze(coverage.missing) }),
  });
}
