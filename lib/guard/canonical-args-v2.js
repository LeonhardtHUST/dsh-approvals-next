import { createHash } from 'node:crypto';

/**
 * Versioned stable argument canonicalisation for exact-call rules (plan §10.4 step 2).
 *
 * Rules stay readable by their original version; new entries use this one. This module
 * never migrates or re-hashes a legacy entry, never widens a stored grant, and never
 * decides whether a call is allowed — it only produces the signature a policy layer
 * may compare against.
 */
export const CANONICAL_ARGS_VERSION = 'args-v3';
export const CANONICAL_SHELL_VERSION = 'shell-v4';
const LEGACY_TAGS = ['args-v2', 'shell-v3'];

const fail = () => { throw new TypeError('invalid_rule_arguments'); };

function canonical(value, seen) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) fail();
    return JSON.stringify(value);
  }
  if (typeof value !== 'object' || seen.has(value)) fail();
  if (Object.getOwnPropertySymbols(value).some(symbol => Object.prototype.propertyIsEnumerable.call(value, symbol))) fail();
  seen.add(value);
  const read = (key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !Object.hasOwn(descriptor, 'value')) fail();
    return canonical(descriptor.value, seen);
  };
  let text;
  if (Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.length !== value.length) fail();
    text = `[${keys.map((_, index) => read(String(index))).join(',')}]`;
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) fail();
    text = `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${read(key)}`).join(',')}}`;
  }
  seen.delete(value);
  return text;
}

/**
 * `nativeSchemaVerified` must come from a verified native provider/schema registry;
 * only then is the single display-only field `description` dropped. Every execution
 * affecting field (timeout, workdir, sandbox permissions, background flags) is kept.
 */
export function canonicalArguments(args, { nativeSchemaVerified = false } = {}) {
  if (typeof nativeSchemaVerified !== 'boolean') fail();
  if (args === null || typeof args !== 'object' || Array.isArray(args)) fail();
  if (Object.getPrototypeOf(args) !== Object.prototype && Object.getPrototypeOf(args) !== null) fail();
  if (!nativeSchemaVerified) return canonical(args, new Set());
  const { description: _display, ...rest } = args;
  return canonical(rest, new Set());
}

export function argumentsDigest(args, options) {
  return createHash('sha256').update(canonicalArguments(args, options), 'utf8').digest('hex');
}

/** Shell rules bind the host-verified cwd together with the arguments. */
export function ruleSignature({ tool, args, executionCwd, shell = false, nativeSchemaVerified = false } = {}) {
  if (typeof tool !== 'string' || tool.trim() === '' || tool.length > 256 || typeof shell !== 'boolean') fail();
  if (shell && (typeof executionCwd !== 'string' || executionCwd === '')) return null;
  // The verified cwd travels inside the canonical payload, so an identical command
  // string in another directory can never hit the same rule.
  const payload = shell ? { cwd: executionCwd, args } : args;
  return `${tool}\u0000${shell ? CANONICAL_SHELL_VERSION : CANONICAL_ARGS_VERSION}:${argumentsDigest(payload, { nativeSchemaVerified })}`;
}

/** A legacy entry is only ever matched by its own tag; it is never reinterpreted. */
export function isLegacySignature(signature) {
  if (typeof signature !== 'string') fail();
  return LEGACY_TAGS.some(tag => signature.includes(`\u0000${tag}:`));
}
