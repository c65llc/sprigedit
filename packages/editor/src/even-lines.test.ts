import { expect, it, vi } from 'vitest';
import { createEvenLines } from './index';
import { initEditorCoreSyncForTests } from './test-init';

const words = 'one two three four five six'.split(' ').map((text) => ({ text, width: text.length * 8, spaceAfter: 4 }));

it('has no answer until the core is ready, then calls back and breaks lines', () => {
  const { breakLines, onReady } = createEvenLines();
  const ready = vi.fn();
  onReady(ready);
  expect(breakLines(words, { measure: 100, em: 16 })).toBeNull();
  expect(ready).not.toHaveBeenCalled();

  initEditorCoreSyncForTests();
  expect(ready).toHaveBeenCalledOnce();
  const lines = breakLines(words, { measure: 100, em: 16 })!;
  expect(lines.length).toBeGreaterThan(1);
  expect(lines[0]!.start).toBe(0);
  expect(lines.at(-1)!.end).toBe(words.length);
});
