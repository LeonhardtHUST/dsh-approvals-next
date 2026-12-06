/**
 * Environment projection (plan §8.1 `inspect_env`). Pure shaping over observations a
 * trusted adapter already made: it reads no process environment, spawns nothing, and
 * never dumps the whole environment.
 *
 * A value is only ever emitted for a key that is both explicitly requested and
 * classified `public`. Existence and sensitivity category may be reported for other
 * keys, but never their contents.
 */
const MAX_KEYS = 64;
const categories = ['public', 'sensitive', 'secret'];
const id = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 256;
const isCount = value => Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
const fail = () => { throw new TypeError('invalid_env_observation'); };
const exact = (value, fields) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));

/**
 * `requested` must be a subset of `allowlist`: a query can only ask for values that a
 * capability config already authorised by name and purpose.
 */
export function buildEnvProjection({ requested, allowlist, observations, maxKeys = MAX_KEYS } = {}) {
  if (!Array.isArray(requested) || !requested.every(id) || new Set(requested).size !== requested.length
    || !Array.isArray(allowlist) || allowlist.length === 0 || !allowlist.every(id)
    || !Array.isArray(observations) || !isCount(maxKeys) || maxKeys < 1 || maxKeys > MAX_KEYS) fail();
  const allow = new Set(allowlist);
  const wanted = new Set(requested);
  for (const name of wanted) if (!allow.has(name)) fail();
  const seen = new Set();
  const projected = [];
  let truncated = false;
  for (const observation of observations) {
    if (!exact(observation, ['name', 'present', 'category']) && !exact(observation, ['name', 'present', 'category', 'value'])) fail();
    const { name, present, category } = observation;
    if (!id(name) || typeof present !== 'boolean' || !categories.includes(category) || seen.has(name)) fail();
    seen.add(name);
    const hasValue = Object.hasOwn(observation, 'value');
    if (hasValue && (typeof observation.value !== 'string' || category !== 'public')) fail();
    if (projected.length >= maxKeys) { truncated = true; continue; }
    const record = { name, present, category };
    // Values only for requested public keys; everything else stays a presence report.
    if (hasValue && wanted.has(name) && allow.has(name) && category === 'public') record.value = observation.value;
    projected.push(record);
  }
  return Object.freeze({
    entries: Object.freeze(projected.map(entry => Object.freeze(entry))),
    coverage: Object.freeze({ status: truncated ? 'partial' : 'complete', missing: Object.freeze(truncated ? ['max_keys'] : []) }),
  });
}
