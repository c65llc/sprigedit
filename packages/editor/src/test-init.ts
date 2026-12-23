// Test-only synchronous wasm bootstrap (#722). Instantiates the committed
// `@sprigedit/editor-wasm` artifact from disk via `initSync` — the node path
// `golden.test.ts` uses — so suites that exercise the editor core under
// vitest/jsdom (e.g. `@amicus/ui`'s table widget) can call the synchronous core
// without the browser's async `initEditorCore()` fetch. NOT for production: apps
// boot the core via `initEditorCore()`.
//
// Lives in `@sprigedit/editor` (which has node types) to centralize this
// node-dependent test bootstrap. NOTE: it imports `node:*` and ships as TS
// source via package exports, so any consumer that typechecks this file must
// enable Node types in its tsconfig (as `@amicus/ui` now does).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { initSync } from '@sprigedit/editor-wasm';
import { __markEditorCoreReadyForTests } from './index';

/**
 * Synchronously instantiate the editor wasm core from the committed artifact.
 * Idempotent enough for a vitest `setupFiles` entry (each worker calls it once).
 */
export const initEditorCoreSyncForTests = (): void => {
  // Resolve the sibling wasm package relative to this file (packages/editor/src
  // → packages/editor-wasm/pkg) rather than assuming a fixed repo-root depth.
  const here = dirname(fileURLToPath(import.meta.url));
  initSync({ module: readFileSync(resolve(here, '../../editor-wasm/pkg/amicus_editor_bg.wasm')) });
  // The sync path bypasses `initEditorCore()`, so flip the readiness flag that
  // `segmentForEditor` now gates on (#735) — without it, `segment` would return
  // no blocks under vitest even though the core is fully instantiated.
  __markEditorCoreReadyForTests();
};
