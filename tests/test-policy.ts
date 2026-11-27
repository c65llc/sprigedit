import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type TestFramework = 'vitest' | 'playwright';

export interface QuarantineEntry {
  id: string;
  framework: TestFramework;
  scope: string;
  path: string;
  leafTitle: string;
  titlePattern?: string;
  issue: string;
  owner: string;
  reason: string;
  added: string;
  expires: string;
}

interface QuarantineFile {
  version: number;
  entries: QuarantineEntry[];
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const registryPath = process.env.TEST_QUARANTINE_FILE
  ? resolve(process.env.TEST_QUARANTINE_FILE)
  : resolve(repoRoot, '.github/ci/test-quarantine.json');

function registry(): QuarantineFile {
  const parsed = JSON.parse(readFileSync(registryPath, 'utf8')) as QuarantineFile;
  if (parsed.version !== 1 || !Array.isArray(parsed.entries)) {
    throw new Error('unsupported .github/ci/test-quarantine.json format: expected { "version": 1, "entries": [] }');
  }
  return parsed;
}

function activeEntries(framework: TestFramework, scope: string): QuarantineEntry[] {
  if (!process.env.CI || process.env.RUN_QUARANTINED === '1') return [];
  const now = new Date().toISOString().slice(0, 10);
  return registry().entries.filter((entry) => {
    if (entry.framework !== framework || entry.scope !== scope) return false;
    if (entry.expires < now) {
      throw new Error(`test quarantine ${entry.id} expired on ${entry.expires}; fix or renew it with review`);
    }
    if (!existsSync(resolve(repoRoot, entry.path))) {
      throw new Error(`test quarantine ${entry.id} points at missing file ${entry.path}`);
    }
    return true;
  });
}

/** Paths relative to a package's Vitest config, excluded only under CI. */
export function quarantinedVitestPattern(scope: string): RegExp | undefined {
  const patterns = activeEntries('vitest', scope)
    .map((entry) => entry.titlePattern)
    .filter((value): value is string => !!value);
  return patterns.length > 0
    ? new RegExp(`^(?!.*(?:${patterns.map((pattern) => `(?:${pattern})`).join('|')})).*$`)
    : undefined;
}

/** Full-title matcher excluded from Playwright's primary CI run. */
export function quarantinedPlaywrightPattern(scope: string): RegExp | undefined {
  const patterns = activeEntries('playwright', scope)
    .map((entry) => entry.titlePattern)
    .filter((value): value is string => !!value);
  return patterns.length > 0 ? new RegExp(patterns.map((pattern) => `(?:${pattern})`).join('|')) : undefined;
}
