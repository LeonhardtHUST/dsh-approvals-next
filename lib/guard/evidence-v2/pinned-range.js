const id = value => typeof value === 'string' && value.trim() !== '' && value.length <= 256;
const nat = value => Number.isSafeInteger(value) && value >= 0;
const exact = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const stop = reason => ({ status: 'unavailable', reason });
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * Scope: one review and its caller backend. A trusted adapter supplies pre-authorized
 * regular-file capabilities. It must enforce confinement and pinned-object range IO.
 * No path, URL, environment variable, or arbitrary adapter is selected by the query.
 */
export function createPinnedRangeReader({ backendId, files, limits, readPinnedRange, signal }) {
  if (!id(backendId) || typeof readPinnedRange !== 'function' || !(signal instanceof AbortSignal)
    || !(files instanceof Map) || !exact(limits, ['maxReads', 'maxFileBytes', 'maxResultBytes'])
    || ![limits.maxReads, limits.maxFileBytes, limits.maxResultBytes].every(value => nat(value) && value > 0)) {
    throw new TypeError('invalid_range_reader');
  }
  const { maxReads, maxFileBytes, maxResultBytes } = limits;
  const grants = new Map();
  for (const [ref, file] of files) {
    if (!id(ref) || !file || file.backendId !== backendId || file.kind !== 'regular'
      || file.sensitivity !== 'public' || !id(file.objectRef) || !id(file.version) || !nat(file.size)) {
      throw new TypeError('invalid_range_grant');
    }
    grants.set(ref, Object.freeze({ objectRef: file.objectRef, version: file.version, size: file.size }));
  }
  const attempted = new Map();
  let reads = 0, resultBytes = 0;
  return async function readRange(query) {
    if (signal.aborted) return stop('cancelled');
    if (!exact(query, ['ref', 'start', 'length']) || !id(query.ref) || !nat(query.start)
      || !nat(query.length) || query.length === 0) return stop('invalid_query');
    const { ref, start, length } = query;
    const file = grants.get(ref);
    if (!file) return stop('not_authorized');
    if (start >= file.size) return stop('invalid_range');
    const requested = Math.min(length, file.size - start);
    // Key by object, not public aliases; failed or concurrent operations still cost budget.
    const prior = attempted.get(file.objectRef) ?? 0;
    if (reads >= maxReads || requested > maxFileBytes - prior || resultBytes >= maxResultBytes) return stop('budget_exhausted');
    attempted.set(file.objectRef, prior + requested);
    reads++;
    let abort;
    try {
      const cancelled = Symbol('cancelled');
      const aborted = new Promise(resolve => { abort = () => resolve(cancelled); signal.addEventListener('abort', abort, { once: true }); });
      const raw = await Promise.race([aborted, Promise.resolve().then(() => signal.aborted ? cancelled
        : readPinnedRange({ backendId, objectRef: file.objectRef, version: file.version, start, length: requested, signal }))]);
      if (signal.aborted || raw === cancelled) return stop('cancelled');
      if (!raw || raw.backendId !== backendId || raw.objectRef !== file.objectRef || raw.version !== file.version) return stop('object_unverified');
      if (raw.start !== start || !(raw.bytes instanceof Uint8Array) || raw.bytes.byteLength !== requested) return stop('range_unverified');
      const text = decoder.decode(raw.bytes);
      const result = { status: 'available', ref, version: file.version, start, end: start + requested,
        coverage: start === 0 && requested === file.size ? 'complete' : 'partial', text };
      const bytes = Buffer.byteLength(JSON.stringify(result));
      if (bytes > maxResultBytes - resultBytes) return stop('budget_exhausted');
      resultBytes += bytes;
      return result;
    } catch { return stop(signal.aborted ? 'cancelled' : 'backend_unavailable'); }
    finally { if (abort) signal.removeEventListener('abort', abort); }
  };
}
