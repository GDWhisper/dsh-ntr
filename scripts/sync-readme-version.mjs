import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Runs from the `version` lifecycle: npm has already written the new version
// into package.json by the time this executes, so the READMEs can follow it.
const root = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const README_FILES = ['README.md', 'README.en.md'];
const VERSION_REF = /(?<![\w/-])dsh-ntr@\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?![\w./-])/g;

if (typeof version !== 'string' || version === '') {
  console.error('sync-readme-version: package.json has no version string');
  process.exit(1);
}

// Validate every README before touching any of them: a half-synced set of
// docs after a failed `npm version` is harder to notice than no change at all.
const updates = [];
const missing = [];
for (const file of README_FILES) {
  const path = join(root, file);
  const before = readFileSync(path, 'utf8');
  if (!before.match(VERSION_REF)) {
    missing.push(file);
    continue;
  }
  const after = before.replace(VERSION_REF, `dsh-ntr@${version}`);
  if (after !== before) updates.push({ path, after });
}

if (missing.length > 0) {
  console.error(`sync-readme-version: no dsh-ntr@<version> example found in ${missing.join(', ')}`);
  process.exit(1);
}
for (const { path, after } of updates) writeFileSync(path, after);
console.log(`sync-readme-version: README install examples now point at ${version}`);
