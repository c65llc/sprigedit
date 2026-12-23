#!/usr/bin/env node
// Fail if a workspace package lacks a script `make ci` relies on.
//
// The root scripts run `pnpm -r --if-present run <script>`, and `--if-present`
// skips a package without the script in silence: a package that lost its
// `test:coverage` would drop out of CI while CI stayed green. This check makes
// the expected set explicit. A new package must be added to REQUIRED, which is
// the point: someone decides what CI runs for it.
//
// Usage: node scripts/check-package-scripts.mjs
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const TS = ['typecheck', 'lint', 'test:coverage'];
const REQUIRED = {
  '@sprigedit/editor': TS,
  '@sprigedit/markdown-editor': TS,
  '@sprigedit/markdown-editor-react': TS,
  '@sprigedit/markdown-editor-preact': TS,
  '@sprigedit/markdown-editor-vue': TS,
  // Plain JavaScript: nothing to typecheck.
  '@sprigedit/eslint-config': ['lint', 'test:coverage'],
  // The committed wasm-pack artifact: `make wasm-check` is its gate.
  '@sprigedit/editor-wasm': [],
  // The demo has no unit tests; its Playwright suite (`test:e2e`) needs a
  // browser, so `make ci` does not run it. `pnpm -F demo test:e2e` does.
  demo: ['typecheck', 'lint', 'test:e2e'],
  // Unit state tests and static build run in node-check; browser/native jobs
  // exercise interactions and packaged hosts separately.
  'sprig-edit': ['typecheck', 'lint', 'test', 'build', 'test:e2e'],
};

const problems = [];
const seen = new Set();
for (const dir of ['packages', 'apps']) {
  const base = join(root, dir);
  if (!existsSync(base)) continue;
  for (const name of readdirSync(base)) {
    const manifest = join(base, name, 'package.json');
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    seen.add(pkg.name);
    const required = REQUIRED[pkg.name];
    if (!required) {
      problems.push(`${dir}/${name}: ${pkg.name} is not listed in scripts/check-package-scripts.mjs`);
      continue;
    }
    for (const script of required) {
      if (!pkg.scripts?.[script]) problems.push(`${dir}/${name}: ${pkg.name} has no "${script}" script`);
    }
  }
}
for (const name of Object.keys(REQUIRED)) {
  if (!seen.has(name)) problems.push(`${name} is listed but no workspace package has that name`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`❌ ${problem}`);
  process.exit(1);
}
console.log(`✅ every workspace package has the scripts CI runs (${seen.size} checked)`);
