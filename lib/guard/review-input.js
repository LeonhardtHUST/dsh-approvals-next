import { projectPublicRationale } from "./explanation.js";

// The corrective projection retains the existing model questions and state keys.
export const REVIEW_INPUT_VERSION = "review-input-v1-head-tail";
const MAX_SCAN_UNITS = 1024 * 1024;
const MAX_TREE_NODES = 4096;
export const SENSITIVE_REVIEW_KEY = /(?:api.?key|authorization|credential|password|passwd|secret|token|headers|cookie)/i;

export function scrubReviewText(text, onSensitive = () => {}) {
  if (typeof text !== "string") return "";
  return text.replace(/\b(?:sk-|Bearer\s+|gh[pousr]_|github_pat_)[A-Za-z0-9_.~+/=-]{8,}/gi, (match) => { onSensitive(match); return "[redacted]"; })
    .replace(/(\b(?:api[ _-]?key|password|passwd|token|secret|credential|cookie)\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi, (match, prefix) => { onSensitive(match.slice(prefix.length).replace(/^["']|["']$/g, "")); return `${prefix}[redacted]`; });
}

function sanitizeArguments(input) {
  const completeness = { omittedEntries: 0, depthLimited: false, resourceLimited: false };
  const literals = new Set();
  let literalsComplete = true;
  const onSensitive = (text) => {
    if (text && literals.size < 256) literals.add(text);
    else if (text) literalsComplete = false;
  };
  let unitsLeft = MAX_SCAN_UNITS;
  let nodesLeft = MAX_TREE_NODES;
  const ancestors = new Set();
  function visit(value, depth) {
    if (--nodesLeft < 0) { completeness.resourceLimited = true; return "[resource-limited]"; }
    if (depth > 8) { completeness.depthLimited = true; return "[depth-limited]"; }
    if (typeof value === "string") {
      if (value.length > unitsLeft) {
        completeness.resourceLimited = true;
        return "[resource-limited]";
      }
      unitsLeft -= value.length;
      return scrubReviewText(value, onSensitive);
    }
    if (value === null || typeof value === "boolean" || typeof value === "number") return value;
    if (typeof value !== "object" || ancestors.has(value)) { completeness.resourceLimited = true; return "[unavailable]"; }
    ancestors.add(value);
    let projected;
    if (Array.isArray(value)) {
      const end = Math.min(40, value.length);
      completeness.omittedEntries += value.length - end;
      projected = [];
      for (let i = 0; i < end; i += 1) {
        if (nodesLeft <= 0) { completeness.resourceLimited = true; completeness.omittedEntries += end - i; break; }
        projected.push(ownData(value, i, depth));
      }
    } else {
      const keys = Object.keys(value);
      const end = Math.min(60, keys.length);
      completeness.omittedEntries += keys.length - end;
      projected = Object.create(null);
      for (let i = 0; i < end; i += 1) {
        if (nodesLeft <= 0) { completeness.resourceLimited = true; completeness.omittedEntries += end - i; break; }
        const key = keys[i];
        if (key.length > unitsLeft) { completeness.resourceLimited = true; completeness.omittedEntries += 1; continue; }
        unitsLeft -= key.length;
        const safeKey = scrubReviewText(key, onSensitive);
        if (Object.hasOwn(projected, safeKey)) { completeness.omittedEntries += 1; continue; }
        if (SENSITIVE_REVIEW_KEY.test(key)) {
          const item = Object.getOwnPropertyDescriptor(value, key)?.value;
          if (typeof item === "string") onSensitive(item);
          else if (item != null) literalsComplete = false;
          projected[safeKey] = "[redacted]";
        } else projected[safeKey] = ownData(value, key, depth);
      }
    }
    ancestors.delete(value);
    return projected;
  }
  function ownData(object, key, depth) {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (descriptor && Object.hasOwn(descriptor, "value")) return visit(descriptor.value, depth + 1);
    completeness.resourceLimited = true;
    return "[unavailable]";
  }
  const serialized = JSON.stringify(visit(input ?? {}, 0));
  return { serialized, completeness, projectRationale(raw) {
    if (typeof raw === "string" && raw && (!literalsComplete || completeness.omittedEntries || completeness.resourceLimited || completeness.depthLimited)) {
      return { status: "omitted_sensitive", text: null, source: "model", truncated: false };
    }
    return projectPublicRationale(raw, Array.from(literals));
  } };
}

const isLow = (unit) => unit >= 0xdc00 && unit <= 0xdfff;
const isHigh = (unit) => unit >= 0xd800 && unit <= 0xdbff;
const count = (value, fallback) => Number.isFinite(Number(value)) ? Math.min(Math.max(0, Math.floor(Number(value))), MAX_SCAN_UNITS) : fallback;
export const legacyReviewSlice = (maxStateChars) => Math.floor(Math.max(500, Number(maxStateChars) || 6000) / 5);

export function headTailReviewText(text, head, tail, marker = true) {
  if (text.length <= head + tail) return { text, omittedUtf16: 0 };
  let end = head;
  let start = text.length - tail;
  if (isHigh(text.charCodeAt(end - 1)) && isLow(text.charCodeAt(end))) end -= 1;
  if (isHigh(text.charCodeAt(start - 1)) && isLow(text.charCodeAt(start))) start += 1;
  const omittedUtf16 = start - end;
  return { text: `${text.slice(0, end)}${marker ? `\n...[省略 ${omittedUtf16} 字符]...\n` : ""}${text.slice(start)}`, omittedUtf16 };
}

/** Scan/redact raw data once, then apply head/tail once to sanitized JSON. */
export function prepareReviewArguments(args, config = {}) {
  const { serialized, completeness, projectRationale } = sanitizeArguments(args);
  const slice = legacyReviewSlice(config.maxStateChars);
  const configuredHead = count(config.argsHeadChars, 1024);
  const configuredTail = count(config.argsTailChars, 256);
  // Reserve the configured tail if the older per-field ceiling is binding.
  const tail = Math.min(configuredTail, configuredHead > 0 ? slice - 1 : slice);
  const head = Math.min(configuredHead, slice - tail);
  const preview = headTailReviewText(serialized, head, tail);
  return {
    preview: preview.text,
    projectRationale,
    completeness: { format: "json-preview", omittedUtf16: preview.omittedUtf16, ...completeness },
  };
}

export function prepareReviewContextText(value, slice) {
  if (typeof value !== "string") return { text: "", omittedUtf16: 0, resourceLimited: false };
  if (value.length > MAX_SCAN_UNITS) return { text: "[resource-limited]", omittedUtf16: value.length, resourceLimited: true };
  return { ...headTailReviewText(scrubReviewText(value), count(slice, 0), 0, false), resourceLimited: false };
}

export const CANDIDATE_REVIEW_INPUT_VERSION = "review-input-v2-candidate";

/** Offline candidate; state is the already-sanitized V1 projection, not tool args. */
export function candidateReviewerInput({ state, context, policyMode, advisory }) {
  return {
    hostFacts: {
      approvalPolicy: context.approvalPolicy ?? "unknown",
      approvalAvailable: context.approvalAvailable ?? "unknown",
      sandboxMode: context.sandboxMode ?? "unknown",
      mandatoryClassification: state.permissionContext?.mandatory ?? "unknown",
      policyMode: ["observe", "enforce"].includes(policyMode) ? policyMode : "unknown",
      reasons: state.reasonCodes ?? [],
      effect: state.effect ?? null,
      cwd: state.cwd ?? null,
      cwdSource: state.cwdSource ?? "unknown",
      workspaceRoots: state.workspaceRoots ?? [],
    },
    call: { tool: state.tool, argsPreview: state.args_preview },
    task: {
      originalUserGoal: state.trustedContext?.originalUserGoal ?? "unknown",
      goalSource: state.trustedContext?.goalSource ?? "unknown",
      recent: state.recent ?? "",
      recentAuthority: "untrusted-context-only",
    },
    ...(advisory === undefined ? {} : { advisory }),
    completeness: state.completeness,
  };
}
