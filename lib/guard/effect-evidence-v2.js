import { classifyToolEffect } from './effects.js';

const identityFields = ['callRef', 'attemptRef', 'backendRef', 'bindingRef', 'authorityEpoch', 'policyEpoch'];
const observedKinds = ['read_local', 'write_workspace', 'internal_message', 'internal_state', 'external_network', 'privileged', 'destructive'];
const lexicalCodes = ['possible-shell-privilege-change', 'possible-shell-destructive-effect', 'possible-shell-external-effect'];
const safeId = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 256;

/**
 * Supplemental effect evidence only. expected and observation are private trusted
 * adapter facts, not tool arguments, model claims, or raw text. Policy stays separate.
 */
export function classifyEffectEvidence(input, { expected, observation } = {}) {
  if (expected && observation && identityFields.every(field => Object.hasOwn(expected, field) && Object.hasOwn(observation, field)
      && safeId(expected[field]) && expected[field] === observation[field])
    && Object.hasOwn(observation, 'coverage') && observation.coverage === 'complete'
    && Object.hasOwn(observation, 'bindingLevel') && observation.bindingLevel === 'atomic_snapshot'
    && Object.hasOwn(observation, 'effect') && observedKinds.includes(observation.effect)
    && Object.hasOwn(observation, 'scope') && ['inside', 'outside', 'not_applicable'].includes(observation.scope)
    && (observation.effect !== 'write_workspace' || observation.scope !== 'not_applicable')) {
    return { grade: 'proven_effect', effect: observation.effect, scope: observation.scope };
  }
  const candidate = classifyToolEffect(input);
  return candidate.reasonCodes.some(code => lexicalCodes.includes(code))
    ? { grade: 'lexical_suspicion', effect: candidate.kind }
    : { grade: 'unknown_effect' };
}
