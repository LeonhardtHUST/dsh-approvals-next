#!/usr/bin/env node
/**
 * Cloud→local handoff checker (plan §21/§16.3 G6).
 *
 * For every cloud commit listed in CLOUD_COMMITS.json it reports whether this
 * repository contains a local commit with the same subject whose patch is identical,
 * or a local commit that deliberately diverged (conflict resolution / preserved local
 * fixes). It never rewrites history and never fetches: both sides must already be
 * present in the local object database.
 *
 * Usage: node scripts/verify-cloud-handoff.mjs --manifest <file> --repo-key de|notifier [--json]
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values: flags } = parseArgs({
  options: { manifest: { type: 'string' }, 'repo-key': { type: 'string' }, json: { type: 'boolean' }, explain: { type: 'boolean' }, help: { type: 'boolean' } },
});
if (flags.help || !flags.manifest || !flags['repo-key']) {
  process.stderr.write('Usage: node scripts/verify-cloud-handoff.mjs --manifest <CLOUD_COMMITS.json> --repo-key de|notifier [--json] [--explain]\n');
  process.exit(flags.help ? 0 : 2);
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
const tryGit = (...args) => { try { return git(...args); } catch { return null; } };
// Probe objects without leaking `fatal: Not a valid object name` to stderr.
const hasCommit = sha => { try { execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { stdio: 'ignore' }); return true; } catch { return false; } };

const manifest = JSON.parse(readFileSync(flags.manifest, 'utf8'));
const entry = (manifest.repositories ?? []).find(repository => repository.repo === flags['repo-key']
  || repository.key === flags['repo-key'] || (flags['repo-key'] === 'de' && !repository.repo && manifest.repositories.indexOf(repository) === 0)
  || (flags['repo-key'] === 'notifier' && !repository.repo && manifest.repositories.indexOf(repository) === 1));
if (!entry) {
  process.stderr.write(`no repository entry for ${flags['repo-key']}\n`);
  process.exit(2);
}

const head = git('rev-parse', 'HEAD');
const localCommits = git('log', '--format=%H%x00%s', head).split('\n').filter(Boolean)
  .map(line => { const [sha, subject] = line.split('\u0000'); return { sha, subject }; });
const patchId = sha => {
  const diff = tryGit('show', '--pretty=format:', '--patch', sha);
  if (diff === null) return null;
  if (diff === '') return 'empty';
  try { return execFileSync('git', ['patch-id', '--stable'], { input: diff, encoding: 'utf8' }).trim().split(' ')[0]; } catch { return null; }
};

const rows = [];
for (const commit of entry.commits ?? []) {
  const cloudSha = commit.sha ?? commit.cloud_sha;
  const subject = commit.subject ?? '';
  const present = hasCommit(cloudSha);
  const cloudPatch = present ? patchId(cloudSha) : null;
  const candidates = localCommits.filter(local => local.subject === subject);
  let state = 'missing', localSha = null, reason = null;
  if (candidates.length === 0) {
    reason = 'no local commit with this subject';
  } else if (!present) {
    state = 'cloud-object-absent';
    localSha = candidates[0].sha;
    reason = 'cloud commit object is not in this repository';
  } else {
    const match = candidates.find(candidate => patchId(candidate.sha) === cloudPatch);
    if (match) { state = 'identical'; localSha = match.sha; }
    else { state = 'diverged'; localSha = candidates[0].sha; reason = 'local patch differs (conflict resolution or preserved local fix)'; }
  }
  const row = { cloudSha, subject, localSha, state, reason };
  // A divergence must be explainable: report which files each side touched.
  if (flags.explain && state === 'diverged') {
    const filesOf = (sha) => new Set((tryGit('show', '--pretty=format:', '--name-only', sha) ?? '').split('\n').filter(Boolean));
    const cloudFiles = filesOf(cloudSha), localFiles = filesOf(localSha);
    row.explain = {
      cloudOnly: [...cloudFiles].filter(file => !localFiles.has(file)),
      localOnly: [...localFiles].filter(file => !cloudFiles.has(file)),
      shared: [...cloudFiles].filter(file => localFiles.has(file)),
    };
  }
  rows.push(row);
}

const counts = rows.reduce((acc, row) => ({ ...acc, [row.state]: (acc[row.state] ?? 0) + 1 }), {});
const report = { repoKey: flags['repo-key'], head, changeSetId: manifest.changeSetId ?? null, planId: manifest.plan_id ?? null,
  total: rows.length, counts, commits: rows };
if (flags.json) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  // 打印被检仓库路径：脚本查的是**当前目录**的 git，在错误的仓里跑会得出
  // 「missing」这类假结论，头一行必须能让人一眼看出查的是哪个仓。
  process.stdout.write(`Cloud→local handoff for ${report.repoKey} at ${head.slice(0, 7)} in ${process.cwd()} (plan ${report.planId ?? 'unknown'})\n`);
  for (const row of rows) {
    const mark = row.state === 'identical' ? '=' : row.state === 'diverged' ? '~' : '!';
    process.stdout.write(`  ${mark} ${row.cloudSha.slice(0, 7)} ${row.state.padEnd(18)} ${row.localSha ? row.localSha.slice(0, 7) : '-------'} ${row.subject}\n`);
    if (row.explain) {
      const { cloudOnly, localOnly, shared } = row.explain;
      process.stdout.write(`      cloud-only: ${cloudOnly.length ? cloudOnly.join(', ') : '-'}\n`);
      process.stdout.write(`      local-only: ${localOnly.length ? localOnly.join(', ') : '-'}\n`);
      process.stdout.write(`      shared: ${shared.length} file(s)\n`);
    }
  }
  process.stdout.write(`  totals: ${JSON.stringify(counts)}\n`);
}
const hardFailure = rows.some(row => row.state === 'missing' || row.state === 'cloud-object-absent');
process.exit(hardFailure ? 1 : 0);
