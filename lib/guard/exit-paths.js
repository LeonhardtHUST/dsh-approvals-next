/**
 * Registered exit paths for the guard. Plan §22/X07 requires every early-exit branch to
 * be listed and to pass the applicable validator. This is a **static registry**: it
 * proves a branch is known and reviewed, never that its runtime input was authorised.
 */
export const EXIT_PATHS = Object.freeze([
  { id: 'session-allowlist-hit', kind: 'delegate', when: 'an exact argument signature matched a standing or one-shot rule',
    validator: 'rule-signature+current-cwd+binding', source: 'session-allowlist' },
  { id: 'outside-workspace-defer-to-host', kind: 'delegate', when: 'a known workspace write resolves outside the workspace',
    validator: 'fs-contains+host-approval', source: 'workspace-scope' },
  { id: 'bounded-local-destructive-defer-to-host', kind: 'delegate',
    when: 'a single bounded local delete is proven inside workspace or tmp', validator: 'fs-contains+sandbox-mode', source: 'effects.exemption' },
  { id: 'verified-local-operation-defer-to-host', kind: 'delegate', when: 'a read-only or internal-state call passed the mandatory policy',
    validator: 'mandatory-policy', source: 'policy' },
  { id: 'safe-local-operation-host-sandbox', kind: 'delegate', when: 'a safe in-workspace write runs under the host sandbox without an approval channel',
    validator: 'mandatory-policy+sandbox-mode', source: 'policy' },
  { id: 'mandatory-approval', kind: 'ask|delegate|deny', when: 'the mandatory policy demands a decision',
    validator: 'mandatory-policy', source: 'policy.mandatoryApprovalDecision' },
  { id: 'mandatory-deny', kind: 'deny', when: 'the mandatory policy refuses the call', validator: 'mandatory-policy', source: 'policy' },
  { id: 'plugin-approval-grant-unavailable', kind: 'deny', when: 'a rule matched but the caller or cwd changed since the approval',
    validator: 'caller-identity+cwd', source: 'listener' },
  { id: 'approval-wait-timeout', kind: 'deny', when: 'the human decision did not arrive in time', validator: 'none-required', source: 'listener' },
  { id: 'review-cancelled-direct', kind: 'cancel', when: 'the call was aborted before any external decision could apply',
    validator: 'abort-signal', source: 'listener' },
  { id: 'interrupted-review', kind: 'cancel|delegate|deny', when: 'the review deadline expired or the call was aborted',
    validator: 'abort-signal+deadline', source: 'pipeline.interruptedReviewAction' },
  { id: 'verdict-memo', kind: 'delegate|ask|deny', when: 'a cached verdict is reused for the same identity',
    validator: 'cache-identity+authority-epoch', source: 'verdictMemo' },
  { id: 'model-verdict', kind: 'delegate|ask|deny', when: 'the primary or reduced review produced a final action',
    validator: 'review-protocol+mandatory-policy', source: 'listener' },
  { id: 'guard-exception', kind: 'delegate|ask|deny', when: 'the guard threw; explicit permission constraints stay protected',
    validator: 'fallback-policy+approval-availability', source: 'listener' },
  { id: 'fallback-safety-net', kind: 'delegate|ask|deny', when: 'the configured fallback policy decides after a failed primary review',
    validator: 'fallback-policy', source: 'listener' },
]);

const MATCHERS = [
  [/"session-allowlist-hit"/, 'session-allowlist-hit'],
  [/"outside-workspace-defer-to-host"/, 'outside-workspace-defer-to-host'],
  [/"bounded-local-destructive-defer-to-host"/, 'bounded-local-destructive-defer-to-host'],
  [/"verified-local-operation-defer-to-host"/, 'verified-local-operation-defer-to-host'],
  [/"safe-local-operation-host-sandbox"/, 'safe-local-operation-host-sandbox'],
  [/"plugin-approval-grant-unavailable"/, 'plugin-approval-grant-unavailable'],
  [/"approval-wait-timeout"/, 'approval-wait-timeout'],
  [/"review-cancelled"\s*\}/, 'review-cancelled-direct'],
  [/interruptedAction\(/, 'interrupted-review'],
  [/mandatoryApprovalDecision\(/, 'mandatory-approval'],
  [/mandatory\.reasonCodes\[0\]/, 'mandatory-deny'],
  [/memoized\.verdict/, 'verdict-memo'],
  [/await runFallback\(\)/, 'fallback-safety-net'],
  [/"guard-exception"/, 'guard-exception'],
  [/finalAction/, 'model-verdict'],
];

function classify(argumentText) {
  for (const [pattern, id] of MATCHERS) if (pattern.test(argumentText)) return id;
  return null;
}

function argumentOf(source, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    const character = source[index];
    if (character === '(') depth += 1;
    else if (character === ')') {
      depth -= 1;
      if (depth === 0) return source.slice(openIndex + 1, index);
    }
  }
  return null;
}

/**
 * Scans a source file for `finish(...)` call sites and maps each to a registry id.
 * Unmatched sites are reported so a new early exit cannot ship unregistered.
 */
export function scanExitPaths(source) {
  if (typeof source !== 'string') throw new TypeError('invalid_source');
  const sites = [], unregistered = [];
  const pattern = /\bfinish\(/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    const openIndex = match.index + 'finish'.length;
    const argument = argumentOf(source, openIndex);
    const line = source.slice(0, match.index).split('\n').length;
    if (argument === null) { unregistered.push({ line, snippet: 'unbalanced finish()' }); continue; }
    // An empty argument is a prose mention in a comment, not an exit site.
    if (argument.trim() === '') continue;
    // The arrow-function definition itself is not an exit site.
    if (/^\s*(rawAction|intermediateAction|action)/.test(argument)) continue;
    const id = classify(argument);
    if (id === null) unregistered.push({ line, snippet: argument.replace(/\s+/g, ' ').trim().slice(0, 120) });
    else sites.push({ line, id });
  }
  return { sites, unregistered, registered: EXIT_PATHS.map(entry => entry.id) };
}
