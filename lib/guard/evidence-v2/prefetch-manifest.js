/**
 * Depth-1 static prefetch manifest. Pure bookkeeping over parse results a trusted
 * adapter produced offline: it never imports, sources, evaluates or executes the
 * inspected code, and it never runs a tool to "find out" effects.
 *
 * Anything the allowed parsers cannot prove statically stays an unknown edge.
 */
const id = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 256;
const nat = value => Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
const exact = (value, fields) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const fail = () => { throw new TypeError('invalid_prefetch_input'); };
const depKinds = ['static_import', 'dynamic', 'network', 'unresolved'];
const parseStates = ['static', 'unparsed', 'not_attempted'];

function readNode(node) {
  if (!exact(node, ['ref', 'parserVersion', 'parse', 'deps']) || !id(node.ref)
    || !id(node.parserVersion) || !parseStates.includes(node.parse) || !Array.isArray(node.deps)) fail();
  const seen = new Set();
  const deps = node.deps.map((dep) => {
    if (!exact(dep, ['ref', 'kind']) || !id(dep.ref) || !depKinds.includes(dep.kind) || seen.has(dep.ref)) fail();
    seen.add(dep.ref);
    return { ref: dep.ref, kind: dep.kind };
  });
  return { ref: node.ref, parserVersion: node.parserVersion, parse: node.parse, deps };
}

/**
 * `nodes` must contain the entry plus whatever depth-1 identities the adapter could
 * resolve. Expanding a depth-1 node's own dependencies is explicitly out of scope.
 */
export function buildPrefetchManifest({ entryRef, nodes, limits } = {}) {
  if (!id(entryRef) || !Array.isArray(nodes) || !exact(limits, ['maxFiles', 'maxBytes'])
    || !nat(limits.maxFiles) || limits.maxFiles < 1 || !nat(limits.maxBytes) || limits.maxBytes < 1) fail();
  const byRef = new Map();
  for (const node of nodes.map(readNode)) {
    if (byRef.has(node.ref)) fail();
    byRef.set(node.ref, node);
  }
  const entry = byRef.get(entryRef);
  const entryParsed = entry?.parse === 'static';
  const direct = [], unknownEdges = [], omitted = [];
  let bytes = 0, budgetExhausted = false;
  const push = (record) => {
    const size = Buffer.byteLength(JSON.stringify(record));
    if (direct.length + 1 > limits.maxFiles || bytes + size > limits.maxBytes) { budgetExhausted = true; return false; }
    bytes += size;
    direct.push(record);
    return true;
  };

  if (entry) {
    if (entryParsed) {
      for (const dep of entry.deps) {
        if (dep.kind !== 'static_import') { unknownEdges.push({ ref: dep.ref, kind: dep.kind, reason: 'not_statically_provable' }); continue; }
        const target = byRef.get(dep.ref);
        if (!target) { unknownEdges.push({ ref: dep.ref, kind: 'unresolved', reason: 'identity_not_resolved' }); continue; }
        // Depth-1 nodes are recorded but their own deps are never followed.
        const record = { ref: target.ref, parserVersion: target.parserVersion, parse: target.parse,
          expanded: false, nestedDeps: target.deps.length };
        if (!push(record)) omitted.push({ ref: target.ref, kind: 'budget' });
      }
    } else {
      unknownEdges.push({ ref: entry.ref, kind: 'dynamic', reason: `entry_${entry.parse}` });
    }
  }

  const coverage = {
    status: entryParsed && !budgetExhausted && unknownEdges.length === 0 ? 'complete' : 'partial',
    covered: entryParsed ? [entry.ref, ...direct.map(record => record.ref)] : [],
    missing: [
      ...(entry ? [] : ['entry_identity']),
      ...(entryParsed ? [] : ['entry_static_parse']),
      ...(budgetExhausted ? ['budget'] : []),
      ...(unknownEdges.length > 0 ? ['unknown_edges'] : []),
    ],
  };
  return Object.freeze({
    entryRef,
    entryParserVersion: entry?.parserVersion ?? null,
    depth: 1,
    direct: Object.freeze(direct.map(record => Object.freeze(record))),
    unknownEdges: Object.freeze(unknownEdges.map(edge => Object.freeze(edge))),
    omitted: Object.freeze(omitted.map(item => Object.freeze(item))),
    bytes,
    coverage: Object.freeze({ ...coverage, covered: Object.freeze(coverage.covered), missing: Object.freeze(coverage.missing) }),
  });
}
