#!/usr/bin/env node
/**
 * Static exit-path completeness check (plan §22/X07).
 *
 * Fails when a `finish()` call site in the guard listener is not registered in
 * lib/guard/exit-paths.js, and when a registration no longer has a live call site.
 * Read-only: it parses text and never imports or executes the listener.
 */
import { readFileSync } from 'node:fs';
import { EXIT_PATHS, scanExitPaths } from '../lib/guard/exit-paths.js';

const source = readFileSync(new URL('../lib/guard/listener.js', import.meta.url), 'utf8');
const { sites, unregistered, registered } = scanExitPaths(source);
const observed = new Set(sites.map(site => site.id));
const stale = registered.filter(id => !observed.has(id));
const failures = [];

for (const site of unregistered) {
  failures.push(`unregistered finish() at lib/guard/listener.js:${site.line} — ${site.snippet}`);
}
for (const id of stale) {
  failures.push(`registered exit "${id}" has no live finish() call site`);
}
if (sites.length === 0) failures.push('no finish() call sites were found; the scanner may be broken');

if (failures.length === 0) {
  console.log(`✔ exit paths: ${sites.length} call sites mapped to ${observed.size}/${EXIT_PATHS.length} registered exits`);
  process.exit(0);
}
for (const failure of failures) console.log(`✖ ${failure}`);
process.exit(1);
