import { randomUUID } from 'node:crypto';
import { types } from 'node:util';

// Candidate status-only contract. The runtime entry mounts it, but the guard does not consume it.
export const DE_RESOURCE_STATUS = 'dshDecisionEngineResourceStatus';
export const SRM_RESOURCE_STATUS = 'dshSessionResourceManagerStatus';
const version = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,79}$/u;
const modes = ['off', 'observe', 'enforce'];
const whole = (n, floor) => Number.isSafeInteger(n) && n >= floor && n <= 1024;
const identifier = (v) => typeof v === 'string' && !/[\s\p{Cc}]/u.test(v) && version.test(v);
const plainRecord = (value) => value !== null && typeof value === 'object' && !types.isProxy(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const data = (value, key) => Object.getOwnPropertyDescriptor(value, key)?.value;
const fields = (value, keys) => Object.fromEntries(keys.map((key) => [key, data(value, key)]));

function tokenSet(values) {
  if (types.isProxy(values) || !Array.isArray(values) || values.length > 32) return null;
  const unique = new Set();
  for (let index = 0; index < values.length; index++) {
    const item = data(values, index);
    if (!identifier(item) || unique.has(item)) return null;
    unique.add(item);
  }
  return unique;
}

const runtimeBackends = new Set(['absent', 'unknown', 'mode-advertised', 'mode-not-advertised']);
function readRuntimeDiagnostic(value) {
  if (!plainRecord(value)) return undefined;
  const { integration, canGrant, enforcement, writableRootApi, fs, shell } =
    fields(value, ['integration', 'canGrant', 'enforcement', 'writableRootApi', 'fs', 'shell']);
  if (integration !== 'off' || canGrant !== false || enforcement !== 'unconfirmed' ||
      !['present', 'absent', 'unknown'].includes(writableRootApi) || !runtimeBackends.has(fs) || !runtimeBackends.has(shell)) return undefined;
  return Object.freeze({ integration, writableRootApi, fs, shell, enforcement, canGrant });
}

function capabilitySet(candidate) {
  if (!plainRecord(candidate) || Object.hasOwn(candidate, 'then')) return null;
  const { major, minor, mode, enabled, implementationVersion, generation } =
    fields(candidate, ['major', 'minor', 'mode', 'enabled', 'implementationVersion', 'generation']);
  if (!whole(major, 1) || !whole(minor, 0) || !modes.includes(mode) || typeof enabled !== 'boolean' ||
      !identifier(implementationVersion) || !identifier(generation)) return null;
  const providers = tokenSet(data(candidate, 'providers'));
  const evidenceKinds = tokenSet(data(candidate, 'evidenceKinds'));
  if (!providers || !evidenceKinds) return null;
  const runtime = major === 1 && minor >= 1 ? readRuntimeDiagnostic(data(candidate, 'runtimeDiagnostics')) : undefined;
  return { major, minor, mode, enabled, implementationVersion, providers, evidenceKinds,
    ...(runtime ? { runtimeDiagnostics: runtime } : {}) };
}

export function describeSrmCollaboration(ownCapability, srmCapability) {
  let peerView;
  const state = (label, extra) => ({ state: label, shortcutActive: false, ...peerView, ...extra });
  try {
    const own = capabilitySet(ownCapability);
    if (own === null) return state('local-unavailable');
    if (!own.enabled) return state('disabled-locally');
    if (srmCapability === undefined) return state('no-active-peer');
    const peer = capabilitySet(srmCapability);
    if (peer === null) return state('peer-unavailable');
    peerView = { peerVersion: peer.implementationVersion, peerMajor: peer.major, peerMinor: peer.minor };
    if (!peer.enabled) return state('disabled-by-peer');
    if (peer.major !== own.major) return state('protocol-incompatible');
    if (own.major === 1 && own.minor >= 1 && peer.runtimeDiagnostics) peerView.peerRuntime = peer.runtimeDiagnostics;
    if (own.mode === 'off' || peer.mode === 'off') return state('mode-off');
    const providers = [...own.providers].filter((id) => peer.providers.has(id));
    const evidenceKinds = [...own.evidenceKinds].filter((name) => peer.evidenceKinds.has(name));
    const compatible = { providers, evidenceKinds };
    if (providers.length === 0 || evidenceKinds.length === 0) return state('no-shared-capabilities', compatible);
    if (own.mode !== 'enforce' || peer.mode !== 'enforce') return state('observe-only', compatible);
    return state('candidate-only', compatible); // No trusted release operation is active yet.
  } catch {
    return state('peer-unavailable');
  }
}

/** Mountable in a Cordis fixture. No policy or model-facing registration. */
export function mountSrmCollaborationStatus(ctx, readSettings) {
  if (ctx.get(DE_RESOURCE_STATUS) !== undefined) throw new Error('DE resource status already registered');
  let enabled = true;
  let generation = randomUUID();
  let signature;
  const capabilities = () => {
    if (!enabled) return undefined;
    let caps;
    try { caps = capabilitySet({ ...readSettings(), generation }); } catch { caps = null; }
    if (!enabled) return undefined;
    const metadata = caps === null ? null : {
      ...caps, providers: Object.freeze([...caps.providers]), evidenceKinds: Object.freeze([...caps.evidenceKinds]),
    };
    const current = JSON.stringify(metadata);
    if (signature !== undefined && signature !== current) generation = randomUUID();
    signature = current;
    return metadata === null ? undefined : Object.freeze({ ...metadata, generation });
  };
  const service = Object.freeze({
    capabilities,
    status() {
      const own = capabilities();
      if (!own?.enabled) return describeSrmCollaboration(own);
      let peer, publisher;
      try {
        publisher = ctx.get(SRM_RESOURCE_STATUS);
        peer = publisher === undefined ? undefined : publisher.capabilities() ?? null;
        // Only silence an ordinary native Promise's rejection. Even the
        // native then method consults constructor and Symbol.species.
        if (types.isPromise(peer)) {
          if (Object.getPrototypeOf(peer) === Promise.prototype && !Object.hasOwn(peer, 'constructor')) {
            void Promise.prototype.then.call(peer, undefined, () => {});
          }
          // Exotic promises remain the incompatible publisher's responsibility.
          peer = null;
        }
        // The data parser rejects Proxy and own `then` descriptors without
        // a `has` trap, accessor, or user-supplied iterator.
      } catch { peer = null; }
      // Local reload/disable during the synchronous peer call invalidates the
      // projection; a replacement publisher is only read on a later request.
      const current = capabilities();
      if (!current?.enabled) return describeSrmCollaboration(current);
      if (current.generation !== own.generation) return describeSrmCollaboration(undefined);
      try { if (ctx.get(SRM_RESOURCE_STATUS) !== publisher) peer = null; } catch { peer = null; }
      return describeSrmCollaboration(current, peer);
    },
  });
  ctx.provide(DE_RESOURCE_STATUS, service);
  ctx.effect(() => () => { enabled = false; }, 'DE resource status lifetime');
  return service;
}
