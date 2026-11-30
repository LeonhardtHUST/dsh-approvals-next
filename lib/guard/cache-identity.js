import { GUARD_QUESTIONS_VERSION } from "./advisory.js";
import { fallbackSelection } from "./fallback.js";
import { REVIEW_INPUT_VERSION } from "./review-input.js";

export function reviewCacheIdentity({ argsHash, contextVersion }) {
  if (typeof argsHash !== "string" || !/^[a-f0-9]{64}$/.test(argsHash) || !contextVersion || contextVersion === "unknown") return null;
  return { argsHash, contextVersion, inputVersion: REVIEW_INPUT_VERSION, questionsVersion: GUARD_QUESTIONS_VERSION };
}

// Not the exact key: auxiliary chat and per-call IDs deliberately do not enter
// this identity. With no approval channel, retries must not reroll the review.
export function verdictMemoKey({ session, actorId, tool, identity, pointMode, config, primaryEpoch }) {
  if (!session?.id || !identity || primaryEpoch === null) return null;
  let fallback;
  try { fallback = fallbackSelection(config, session); } catch { return null; }
  return JSON.stringify([
    session.id, actorId, tool, identity, primaryEpoch, pointMode,
    config.mode, config.guardPolicyMode, config.guardFallback, fallback, config.guardReviewActionV2,
    config.tolerance, config.guardDeferOutsideWorkspace, config.guardInjectionAskThreshold,
    config.guardIrreversibleCeiling, config.guardTaskRelevanceFloor,
    config.argsHeadChars, config.argsTailChars, config.maxStateChars, config.recentMessages, config.recentMessageChars,
  ]);
}
