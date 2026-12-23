import { describe, expect, it } from 'vitest';
import { options } from 'preact';

// Its own file, so its own module graph: nothing else has imported the package
// (or `preact/compat`) when this test reads Preact's global hooks.
describe('importing @sprigedit/markdown-editor-preact', () => {
  it('leaves Preact’s global vnode hook alone (does not pull in preact/compat)', async () => {
    // `preact/compat` installs an `options.vnode` hook on import that rewrites
    // `onChange` to `onInput` on text inputs and maps `className` across the
    // entire host app. A component library must not do that to its host.
    const hooks = options as unknown as Record<string, unknown>;
    const before = hooks.vnode;
    await import('./index');
    expect(hooks.vnode).toBe(before);
  });
});
