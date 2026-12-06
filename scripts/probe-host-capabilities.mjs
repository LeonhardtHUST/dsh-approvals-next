#!/usr/bin/env node
/**
 * Read-only Host capability probe (plan §10.2 / CAP00–CAP02).
 *
 * Answers "does this installed Host expose the public member we would need?" by
 * reading package metadata and source text. It does NOT import Host modules, call any
 * Host API, open a page, touch a profile or write anything: importing the Host could
 * run side effects, so evidence here is deliberately limited to contract/source level.
 *
 * Usage: node scripts/probe-host-capabilities.mjs [--host <dsh-package-dir>] [--json]
 * Exit: 0 = probe ran, 2 = the declared Host package could not be located.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values: flags } = parseArgs({ options: { host: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' } } });
if (flags.help) {
  process.stdout.write('Usage: node scripts/probe-host-capabilities.mjs [--host <dsh-package-dir>] [--json]\n');
  process.exit(0);
}

const DEFAULT_HOST = '/root/.local/share/vite-plus/packages/@deepseek-ai/dsh/26848f41-3b82-45ea-ab78-00e612330633/lib/node_modules/@deepseek-ai/dsh';
const host = resolve(flags.host ?? process.env.DSH_HOST_PACKAGE ?? DEFAULT_HOST);
if (!existsSync(join(host, 'package.json'))) {
  process.stderr.write(`Host package not found at ${host}\nPass --host <path to @deepseek-ai/dsh>\n`);
  process.exit(2);
}

const require = createRequire(join(host, 'package.json'));
const hostVersion = JSON.parse(readFileSync(join(host, 'package.json'), 'utf8')).version;
const resolvePackage = (name) => {
  try { return dirname(require.resolve(`${name}/package.json`)); } catch { return null; }
};
const versionOf = (dir) => {
  try { return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version; } catch { return null; }
};
/** Reads the package's entry file text once; never executes it. */
const sourceOf = (dir) => {
  if (dir === null) return null;
  try {
    const meta = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const entry = typeof meta.main === 'string' ? meta.main : 'index.js';
    return readFileSync(join(dir, entry), 'utf8');
  } catch { return null; }
};

// Each probe is a public member we would need for a specific plan gate.
const PROBES = [
  { id: 'CAP01.approval.request', pkg: '@deepseek-ai/dsh-user-approval', token: 'request(',
    need: 'Create a new approval request (does not settle an existing one)' },
  { id: 'CAP01.approval.settle-existing', pkg: '@deepseek-ai/dsh-user-approval', token: 'resolvePending',
    need: 'Settle an enumerated, already-pending approval by owner-issued handle' },
  { id: 'CAP01.remote.pending-events', pkg: '@deepseek-ai/dsh-api-gateway', token: 'getPendingRemoteEvents',
    need: 'Enumerate pending remote events (event + agentId only)' },
  { id: 'CAP01.remote.resolver-handle', pkg: '@deepseek-ai/dsh-api-gateway', token: 'resolverHandle',
    need: 'Owner-issued resolver handle for the same live request' },
  { id: 'CAP02.questions.answer', pkg: '@deepseek-ai/dsh-user-questions', token: 'answer(',
    need: 'Answer a continued question' },
  { id: 'CAP02.questions.live-root', pkg: '@deepseek-ai/dsh-user-questions', token: 'assertLiveRoot',
    need: 'Bind an answer to the exact live root Agent' },
];

const packages = new Map();
for (const probe of PROBES) {
  if (!packages.has(probe.pkg)) {
    const dir = resolvePackage(probe.pkg);
    packages.set(probe.pkg, { dir, version: versionOf(dir), source: sourceOf(dir) });
  }
}
const rows = PROBES.map((probe) => {
  const pkg = packages.get(probe.pkg);
  const present = pkg.source === null ? 'unknown' : pkg.source.includes(probe.token);
  return { id: probe.id, package: probe.pkg, version: pkg.version, member: probe.token, state: present, need: probe.need };
});
const missing = rows.filter(row => row.state === false).map(row => row.id);
const report = { hostVersion, sourceLevelOnly: true, probedAt: new Date().toISOString(),
  note: 'Contract/source evidence only. No Host module was imported, no API was called, no profile was read or written.',
  packages: [...packages].map(([name, meta]) => ({ name, version: meta.version, resolved: meta.dir !== null })),
  probes: rows, absent: missing };

if (flags.json) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  process.stdout.write(`Host @deepseek-ai/dsh ${hostVersion ?? 'unknown'} (source-level probe, nothing imported)\n`);
  for (const row of rows) {
    const mark = row.state === true ? '+' : row.state === false ? '-' : '?';
    process.stdout.write(`  ${mark} ${row.id.padEnd(32)} ${row.package}@${row.version ?? 'n/a'} — ${row.need}\n`);
  }
  process.stdout.write(`  absent members: ${missing.length === 0 ? 'none' : missing.join(', ')}\n`);
}
process.exit(0);
