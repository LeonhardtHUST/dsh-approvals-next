import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

/** Walks docs/ and collects every markdown file (no symlink following). */
function markdownFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) markdownFiles(full, out);
    else if (entry.endsWith('.md')) out.push(full);
  }
  return out;
}

/** Relative links only: absolute URLs and in-page anchors are out of scope here. */
function relativeLinks(text) {
  const links = [];
  const pattern = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    // Markdown allows <path with spaces>; strip the angle brackets before resolving.
    const target = match[1].replace(/^<(.*)>$/, '$1').trim();
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target)) continue;
    links.push(target.split('#')[0]);
  }
  return links.filter(link => link !== '');
}

const files = markdownFiles(join(root, 'docs')).concat([join(root, 'README.md'), join(root, 'README.zh.md')]
  .filter(file => { try { return statSync(file).isFile(); } catch { return false; } }));

test('Every relative documentation link resolves to an existing file', () => {
  const broken = [];
  for (const file of files) {
    for (const link of relativeLinks(readFileSync(file, 'utf8'))) {
      const target = resolve(dirname(file), decodeURIComponent(link));
      try {
        statSync(target);
      } catch {
        broken.push(`${relative(root, file)} -> ${link}`);
      }
    }
  }
  assert.deepEqual(broken, [], `broken relative documentation links:\n${broken.join('\n')}`);
});

test('The documentation set is non-trivial, so the check above is meaningful', () => {
  assert.ok(files.length >= 10, `only ${files.length} markdown files were scanned`);
});
