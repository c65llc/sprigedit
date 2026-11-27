// Visual(Block)-mode task-list widget (#689): a real EditorView in jsdom drives
// the render → checkbox-toggle → source-splice loop, asserting the round-trip
// against the document (the same harness shape as visual-mode-table.test.ts).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

// Count `parseTaskList` calls (#1126) while keeping the REAL parse behavior (the
// TaskListWidget needs genuine items). The mock delegates to the actual
// `./task-list` re-export and increments a hoisted counter, so a test can assert
// that an unchanged block is NOT re-classified on a cursor move / keystroke —
// matching the `parseGfmTable` crossing-count test in rich-mode.test.ts.
const { taskParseCount } = vi.hoisted(() => ({ taskParseCount: { n: 0 } }));
vi.mock('./task-list', async (importActual) => {
  const actual = await importActual<typeof import('./task-list')>();
  return {
    ...actual,
    parseTaskList: (source: string) => {
      taskParseCount.n += 1;
      return actual.parseTaskList(source);
    },
  };
});

import { visualMode, type VisualBlock } from './visual-mode';
import { settleVisualMode } from './visual-shared';
import { TaskListWidget, type TaskListWidgetHost } from './task-list-widget';

const blockSegment = (source: string): VisualBlock[] => {
  const blocks: VisualBlock[] = [];
  let offset = 0;
  for (const chunk of source.split('\n\n')) {
    if (chunk.trim().length > 0) blocks.push({ start: offset, end: offset + chunk.length });
    offset += chunk.length + 2;
  }
  return blocks;
};

const renderBlock = (src: string): string => `<p>${src}</p>`;

const TASKS = '- [ ] one\n- [x] two';
const DOC = `intro\n\n${TASKS}\n\nafter`;

let view: EditorView;

const mount = (doc: string): EditorView =>
  new EditorView({
    state: EditorState.create({ doc, extensions: [visualMode({ segment: blockSegment, renderBlock })] }),
    parent: document.body,
  });

beforeEach(() => {
  view = mount(DOC);
});

afterEach(() => {
  view.destroy();
});

const list = (): HTMLElement => {
  const el = view.contentDOM.querySelector<HTMLElement>('.cm-tasklist');
  expect(el).not.toBeNull();
  return el as HTMLElement;
};

const boxes = (): HTMLInputElement[] => Array.from(list().querySelectorAll<HTMLInputElement>('input.cm-tasklist__box'));

const taskSource = (): string => view.state.doc.toString().split('\n\n')[1] as string;

const mousedown = (el: Element): void => {
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
};

describe('task-list rendering', () => {
  it('renders an inactive task block as a real checkbox list, not literal `[ ]` text', () => {
    expect(boxes().length).toBe(2);
    expect(boxes()[0]?.checked).toBe(false);
    expect(boxes()[1]?.checked).toBe(true);
    expect(list().textContent).not.toContain('[ ]');
    expect(list().textContent).not.toContain('[x]');
  });

  it('marks the done item with data-checked (for the strikethrough label)', () => {
    const items = list().querySelectorAll<HTMLElement>('.cm-tasklist__item');
    expect(items[0]?.dataset.checked).toBeUndefined();
    expect(items[1]?.dataset.checked).toBe('');
  });

  it('renders labels through the injected renderer (inline-unwrapped)', () => {
    view.destroy();
    view = mount('intro\n\n- [ ] **bold**');
    expect(list().querySelector('.cm-tasklist__label')?.innerHTML).toBe('**bold**');
  });

  it('a mixed list is NOT a task list — it stays a plain block widget', () => {
    view.destroy();
    view = mount('intro\n\n- [ ] task\n- plain');
    expect(view.contentDOM.querySelector('.cm-tasklist')).toBeNull();
    expect(view.contentDOM.querySelector('.cm-visual-block')).not.toBeNull();
  });

  it('keeps the caret block raw: a task list containing the cursor shows source', () => {
    const start = DOC.indexOf('- [ ]');
    view.dispatch({ selection: { anchor: start + 2 } });
    expect(view.contentDOM.querySelector('.cm-tasklist')).toBeNull();
  });
});

describe('checkbox toggle', () => {
  it('checking the first box splices `[ ]`→`[x]` into the source', () => {
    mousedown(boxes()[0] as HTMLElement);
    expect(taskSource()).toBe('- [x] one\n- [x] two');
  });

  it('unchecking the second box splices `[x]`→`[ ]`', () => {
    mousedown(boxes()[1] as HTMLElement);
    expect(taskSource()).toBe('- [ ] one\n- [ ] two');
  });

  it('keeps the widget DOM alive across a toggle (no rebuild) and never moves the CM caret', () => {
    const head = view.state.selection.main.head;
    const container = list();
    mousedown(boxes()[0] as HTMLElement);
    expect(view.contentDOM.querySelector('.cm-tasklist')).toBe(container);
    expect(view.state.selection.main.head).toBe(head);
  });
});

describe('label click activates the block (#884)', () => {
  it('clicking a task LABEL reveals the block source for editing', () => {
    // The label is inert rendered HTML; a click must place the caret in the
    // block so the line becomes editable raw source. Before the fix the widget
    // swallowed ALL events (ignoreEvent: true), so the label was uneditable.
    const label = list().querySelector<HTMLElement>('.cm-tasklist__label');
    expect(label).not.toBeNull();
    mousedown(label as HTMLElement);
    // The caret now sits inside the task block → it renders as raw source, so
    // the rendered task-list widget is gone.
    expect(view.contentDOM.querySelector('.cm-tasklist')).toBeNull();
    const head = view.state.selection.main.head;
    const start = DOC.indexOf('- [ ]');
    expect(head).toBeGreaterThanOrEqual(start);
    expect(head).toBeLessThanOrEqual(start + TASKS.length);
  });

  it('a checkbox click still toggles source WITHOUT activating the block', () => {
    const container = list();
    mousedown(boxes()[0] as HTMLElement);
    // Checkbox path is unchanged: source toggles, widget stays (block inactive).
    expect(taskSource()).toBe('- [x] one\n- [x] two');
    expect(view.contentDOM.querySelector('.cm-tasklist')).toBe(container);
  });
});

describe('task-list classification cache (#1126)', () => {
  // `buildDeco` (which probes `parseTaskList` for every non-table inactive block)
  // runs on every cursor move and settle in Visual mode; before #1126 it
  // re-parsed every block each time. These assert the per-source cache memoizes
  // the classification, mirroring the `parseGfmTable` crossing-count tests for
  // Rich mode (rich-mode.test.ts).

  it('does not re-classify a block already seen on a later cursor move', () => {
    // Warm the cache by visiting every block once (each cursor move renders the
    // inactive blocks, classifying their source). A second sweep over the SAME
    // sources is then served entirely from the per-source cache — zero parses.
    view.dispatch({ selection: { anchor: 0 } }); // block 0 active; blocks 1,2 classified
    view.dispatch({ selection: { anchor: DOC.length } }); // block 2 active; blocks 0,1 classified
    taskParseCount.n = 0;
    // Re-visit the same positions: every block source is now cached.
    view.dispatch({ selection: { anchor: 0 } });
    view.dispatch({ selection: { anchor: DOC.length } });
    expect(taskParseCount.n).toBe(0);
  });

  it('re-classifies only the ONE changed block after a settle re-segments', () => {
    // Park the caret in the LAST block so block 0 ("intro") stays inactive (and
    // thus classified) through the edit + settle below. The first move classifies
    // blocks 0 and 1 (caret in block 2), warming the cache for all three.
    view.dispatch({ selection: { anchor: 0 } }); // classify blocks 1,2
    view.dispatch({ selection: { anchor: DOC.length } }); // classify blocks 0,1
    // Edit inside block 0 ("intro"): maps decorations, no parse; the caret (in the
    // tail block) maps forward, staying out of block 0. Then settle — the rebuild
    // re-keys block 0 (one fresh parse); blocks 1,2 are unchanged → cache hits.
    view.dispatch({ changes: { from: 2, insert: 'X' } }); // "in[X]tro"
    taskParseCount.n = 0;
    view.dispatch({ effects: settleVisualMode.of() });
    expect(taskParseCount.n).toBe(1);
  });

  it('re-classifies a block edited into a task list (cache re-keys on edit)', () => {
    // Editing a block's source invalidates its cached classification: the new
    // source is a fresh key, so it parses again — correctness over the cache.
    const doc = '- one\n\nafter'; // block 0 is a plain (non-task) list
    view.destroy();
    view = mount(doc);
    // Park the caret in the trailing block so block 0 stays inactive (rendered),
    // not raw source — otherwise it would never be classified at all.
    view.dispatch({ selection: { anchor: doc.length } });
    expect(view.contentDOM.querySelector('.cm-tasklist')).toBeNull();
    taskParseCount.n = 0;
    // Turn `- one` into a task line `- [ ] one`, then settle to rebuild.
    view.dispatch({ changes: { from: 2, insert: '[ ] ' } });
    view.dispatch({ effects: settleVisualMode.of() });
    expect(taskParseCount.n).toBeGreaterThanOrEqual(1);
    expect(view.contentDOM.querySelector('.cm-tasklist')).not.toBeNull();
  });
});

describe('TaskListWidget', () => {
  it('compares equal by source', () => {
    const host: TaskListWidgetHost = { renderLabel: () => '', replaceSource: () => undefined };
    expect(new TaskListWidget(TASKS, host).eq(new TaskListWidget(TASKS, host))).toBe(true);
    expect(new TaskListWidget(TASKS, host).eq(new TaskListWidget('- [ ] x', host))).toBe(false);
    // #884: ignoreEvent is now selective — true for a checkbox click (CM stays
    // out of the widget's own toggle), false for a label click (so it reaches
    // the mode's click-to-activate). See task-list-widget.test.ts for the split.
    const w = new TaskListWidget(TASKS, host);
    const box = document.createElement('input');
    box.className = 'cm-tasklist__box';
    document.body.append(box);
    let ignored = false;
    box.addEventListener('mousedown', (ev) => {
      ignored = w.ignoreEvent(ev);
    });
    box.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    box.remove(); // keep the test isolated — don't leak the node into document.body
    expect(ignored).toBe(true);
  });
});
