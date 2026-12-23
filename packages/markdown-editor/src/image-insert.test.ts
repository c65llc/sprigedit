import { describe, it, expect, vi } from 'vitest';
import { ChangeSet, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { installRangeRectStubs } from '@sprigedit/editor/test-preset';
import {
  imageInsert,
  insertImageFiles,
  createImageInsertHost,
  planInsert,
  imageMarkdown,
  altFromFileName,
  imageFilesFrom,
  dragCarriesFiles,
  extForImageMime,
  dataUriFor,
  insertOwnLine,
  requestImageStrategyPopover,
  STRATEGY_ROWS,
  type ImageInsertOptions,
} from './image-insert';

// jsdom has no layout: stub the Range/measure surface CM's measure loop needs
// (same preset the floating-toolbar tests install).
installRangeRectStubs();

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe('planInsert (strategy routing + guardrails)', () => {
  const base = { source: 'drop' as const, byteLen: 100, hasPut: true, maxInlineBytes: 1000 };

  it('assetFolder uses the store; degrades to dataURI without one', () => {
    expect(planInsert({ ...base, strategy: 'assetFolder' })).toEqual({
      action: 'assetFolder',
      chip: '→ .assets/ · de-dupes',
    });
    expect(planInsert({ ...base, strategy: 'assetFolder', hasPut: false }).action).toBe('dataURI');
  });

  it('dataURI flips to assetFolder above the guardrail — silent + self-stating', () => {
    expect(planInsert({ ...base, strategy: 'dataURI' }).action).toBe('dataURI');
    expect(planInsert({ ...base, strategy: 'dataURI', byteLen: 5000 })).toEqual({
      action: 'assetFolder',
      chip: '→ .assets/ · too large to inline',
    });
    // No store to flip to → stays inline.
    expect(planInsert({ ...base, strategy: 'dataURI', byteLen: 5000, hasPut: false }).action).toBe('dataURI');
  });

  it('link references a dropped file, but pasted raw bytes prompt', () => {
    expect(planInsert({ ...base, strategy: 'link' }).action).toBe('link');
    expect(planInsert({ ...base, strategy: 'link', source: 'paste' }).action).toBe('prompt');
  });

  it('a picked file is named, so link never has to ask (S4-4)', () => {
    expect(planInsert({ ...base, strategy: 'link', source: 'pick' })).toEqual({
      action: 'link',
      chip: '→ reference only · bytes stay out',
    });
    // And the guardrails read a pick exactly as they read a drop.
    expect(planInsert({ ...base, strategy: 'dataURI', source: 'pick', byteLen: 5000 }).action).toBe('assetFolder');
  });
});

describe('formatting helpers', () => {
  it('derives alt text from the file name (extension off, link-breakers out)', () => {
    expect(altFromFileName('freeze-flow.png')).toBe('freeze-flow');
    expect(altFromFileName('shot (1) [final].png')).toBe('shot 1 final');
    expect(altFromFileName('.png')).toBe('image');
    expect(altFromFileName('')).toBe('image');
  });

  // #2728. `\` is legal in a macOS/Linux file name and a browser hands it to us
  // verbatim in `File.name`, so this is reachable from an ordinary drop — and it
  // fails silently: `![foo\](x.png)` escapes the closing bracket, the label never
  // closes, and the widget disappears with no error anywhere.
  it('neutralizes a backslash, so a trailing one cannot escape the closing bracket', () => {
    expect(altFromFileName('back\\slash.png')).toBe('back slash');
    expect(altFromFileName('foo\\.png')).toBe('foo');
    expect(altFromFileName('foo\\\\\\.png')).toBe('foo');
    expect(altFromFileName('\\.png')).toBe('image');
    // The label closes, which is the only thing the core actually cares about.
    expect(imageMarkdown(altFromFileName('foo\\.png'), 'x.png')).toBe('![foo](x.png)');
  });

  // The exhaustive Android sweep behind #2726 found ONE failure class over its
  // whole alphabet — "sanitized alt ends in an odd number of backslashes" — so
  // that is the property worth pinning rather than a list of examples.
  it('never emits an alt ending in an odd number of backslashes', () => {
    const alphabet = ['a', ']', '[', '\\', '(', ')', '!', '\n', 'é'];
    for (const a of alphabet) {
      for (const b of alphabet) {
        for (const c of alphabet) {
          const alt = altFromFileName(`${a}${b}${c}.png`);
          const trailing = /\\*$/.exec(alt)?.[0].length ?? 0;
          expect(trailing % 2).toBe(0);
        }
      }
    }
  });

  it('builds one markdown image line, escaping spaces in the target', () => {
    expect(imageMarkdown('freeze-flow', '.assets/9f31c2ae.png')).toBe('![freeze-flow](.assets/9f31c2ae.png)');
    expect(imageMarkdown('a', 'my file.png')).toBe('![a](my%20file.png)');
  });

  it('maps browser image MIMEs to normalized extensions', () => {
    expect(extForImageMime('image/png')).toBe('png');
    expect(extForImageMime('image/jpeg')).toBe('jpg');
    expect(extForImageMime('image/jpg')).toBe('jpg');
    expect(extForImageMime('image/gif')).toBe('gif');
    expect(extForImageMime('image/webp')).toBe('webp');
    expect(extForImageMime('image/svg+xml')).toBe('svg');
    expect(extForImageMime('image/heic')).toBe('heic');
    expect(extForImageMime('image/heif')).toBe('heic');
    expect(extForImageMime('IMAGE/PNG')).toBe('png');
    expect(extForImageMime('application/pdf')).toBeNull();
  });

  it('base64-encodes data URIs', () => {
    expect(dataUriFor(new Uint8Array([104, 105]), 'image/png')).toBe('data:image/png;base64,aGk=');
  });

  it('filters image files off a data transfer; drags advertise Files only', () => {
    const img = new File([new Uint8Array([1])], 'a.png', { type: 'image/png' });
    const txt = new File(['x'], 'a.txt', { type: 'text/plain' });
    const dt = { files: [img, txt], types: ['Files'] } as unknown as DataTransfer;
    expect(imageFilesFrom(dt)).toEqual([img]);
    expect(imageFilesFrom(null)).toEqual([]);
    expect(dragCarriesFiles(dt)).toBe(true);
    expect(dragCarriesFiles({ files: [], types: ['text/plain'] } as unknown as DataTransfer)).toBe(false);
  });
});

describe('insertOwnLine', () => {
  const viewWith = (doc: string, anchor = 0): EditorView =>
    new EditorView({ state: EditorState.create({ doc, selection: { anchor } }) });

  it('pads with newlines only where needed', () => {
    const view = viewWith('alpha\nbeta', 5);
    insertOwnLine(view, 5, '![a](x.png)');
    expect(view.state.doc.toString()).toBe('alpha\n![a](x.png)\nbeta');
    view.destroy();

    const atLineStart = viewWith('alpha\nbeta', 6);
    insertOwnLine(atLineStart, 6, '![a](x.png)');
    expect(atLineStart.state.doc.toString()).toBe('alpha\n![a](x.png)\nbeta');
    atLineStart.destroy();

    const empty = viewWith('');
    insertOwnLine(empty, 0, '![a](x.png)');
    expect(empty.state.doc.toString()).toBe('![a](x.png)');
    empty.destroy();
  });
});

// ---------------------------------------------------------------------------
// The wired extension (paste path, popover state)
// ---------------------------------------------------------------------------

const pasteEvent = (files: File[]): Event => {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  // getData satisfies CM's own default paste handler when ours falls through.
  Object.defineProperty(event, 'clipboardData', { value: { files, types: ['Files'], getData: () => '' } });
  return event;
};

const setup = (
  opts: Partial<ImageInsertOptions> & { strategy: () => ReturnType<ImageInsertOptions['getStrategy']> },
) => {
  const view = new EditorView({
    state: EditorState.create({
      doc: 'hello',
      selection: { anchor: 5 },
      extensions: [imageInsert({ getStrategy: opts.strategy, ...opts })],
    }),
  });
  return view;
};

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('imageInsert extension', () => {
  it('paste under dataURI inserts an inline image line at the caret', async () => {
    const view = setup({ strategy: () => 'dataURI' });
    const file = new File([new Uint8Array([104, 105])], 'pic.png', { type: 'image/png' });
    view.contentDOM.dispatchEvent(pasteEvent([file]));
    await flush();
    expect(view.state.doc.toString()).toBe('hello\n![pic](data:image/png;base64,aGk=)');
    view.destroy();
  });

  it('paste under assetFolder puts through the pipeline and references .assets/', async () => {
    const putAsset = vi.fn((_bytes: Uint8Array, ext: string) =>
      Promise.resolve({ asset: { shortName: `9f31c2ae.${ext}` }, deduped: false }),
    );
    const view = setup({ strategy: () => 'assetFolder', putAsset });
    const file = new File([new Uint8Array([1, 2])], 'freeze-flow.png', { type: 'image/png' });
    view.contentDOM.dispatchEvent(pasteEvent([file]));
    await flush();
    expect(putAsset).toHaveBeenCalledOnce();
    expect(putAsset.mock.calls[0]?.[1]).toBe('png');
    expect(view.state.doc.toString()).toBe('hello\n![freeze-flow](.assets/9f31c2ae.png)');
    view.destroy();
  });

  it('contained insertion overrides a legacy inline preference and uses assets', async () => {
    const putAsset = vi.fn(() => Promise.resolve({ asset: { shortName: '9f31c2ae.png' }, deduped: false }));
    const view = setup({ strategy: () => 'dataURI', managed: true, putAsset });
    view.contentDOM.dispatchEvent(pasteEvent([new File(['hi'], 'pic.png', { type: 'image/png' })]));
    await flush();
    expect(putAsset).toHaveBeenCalledOnce();
    expect(view.state.doc.toString()).toContain('.assets/9f31c2ae.png');
    expect(view.state.doc.toString()).not.toContain('data:');
    view.destroy();
  });

  it('contained insertion never falls back to data when the store is unavailable', async () => {
    const onError = vi.fn();
    const view = setup({ strategy: () => 'assetFolder', managed: true, onError });
    view.contentDOM.dispatchEvent(pasteEvent([new File(['hi'], 'pic.png', { type: 'image/png' })]));
    await flush();
    expect(view.state.doc.toString()).toBe('hello');
    expect(onError).toHaveBeenCalledOnce();
    expect(view.dom.querySelector('[role="alert"]')?.textContent).toContain('storage is unavailable');
    const dismiss = Array.from(view.dom.querySelectorAll('button')).find((button) => button.textContent === 'Dismiss');
    dismiss?.click();
    expect(view.dom.querySelector('[role="alert"]')).toBeNull();
    view.destroy();
  });

  it('rejects oversized inline images before constructing a data URL', async () => {
    const onError = vi.fn();
    const view = setup({ strategy: () => 'dataURI', maxInlineBytes: 4, onError });
    view.contentDOM.dispatchEvent(pasteEvent([new File(['too large'], 'pic.svg', { type: 'image/svg+xml' })]));
    await flush();
    expect(view.state.doc.toString()).toBe('hello');
    expect(onError).toHaveBeenCalledOnce();
    view.destroy();
  });

  it('does not dispatch a late asset insertion into a destroyed editor', async () => {
    let complete!: (result: { asset: { shortName: string }; deduped: boolean }) => void;
    const putAsset = vi.fn(
      () =>
        new Promise<{ asset: { shortName: string }; deduped: boolean }>((resolve) => {
          complete = resolve;
        }),
    );
    const view = setup({ strategy: () => 'assetFolder', putAsset });
    view.contentDOM.dispatchEvent(pasteEvent([new File(['x'], 'photo.svg', { type: 'image/svg+xml' })]));
    await flush();
    view.destroy();
    complete({ asset: { shortName: '9f31c2ae.svg' }, deduped: false });
    await flush();
    expect(view.state.doc.toString()).toBe('hello');
  });

  it('paste of raw bytes under link inserts nothing (the popover asks instead)', async () => {
    const view = setup({ strategy: () => 'link' });
    const file = new File([new Uint8Array([1])], 'pic.png', { type: 'image/png' });
    view.contentDOM.dispatchEvent(pasteEvent([file]));
    await flush();
    expect(view.state.doc.toString()).toBe('hello'); // pending the choice
    view.destroy();
  });

  it('non-image pastes fall through untouched', async () => {
    const view = setup({ strategy: () => 'assetFolder' });
    const file = new File(['x'], 'a.txt', { type: 'text/plain' });
    const event = pasteEvent([file]);
    view.contentDOM.dispatchEvent(event);
    await flush();
    // Our handler declined it (CM's own text-paste handler may still consume
    // the event) — the doc gains no image line.
    expect(view.state.doc.toString()).toBe('hello');
    view.destroy();
  });

  it('the strategy popover renders the three rows and persists a choice', async () => {
    const setStrategy = vi.fn();
    const view = setup({
      strategy: () => 'assetFolder',
      setStrategy,
      putAsset: () => Promise.reject(new Error('n/a')),
    });
    view.dispatch({ effects: requestImageStrategyPopover.of() });
    await flush();
    const pop = view.dom.querySelector('.au-md-imgpop');
    expect(pop).not.toBeNull();
    const rows = Array.from(pop?.querySelectorAll('.au-md-imgpop__row') ?? []);
    expect(rows).toHaveLength(STRATEGY_ROWS.length);
    expect(rows.map((r) => r.querySelector('.au-md-imgpop__label')?.textContent)).toEqual([
      'Link',
      'Inside the text',
      'Asset folder',
    ]);
    // Active strategy is the checked row.
    expect(rows[2]?.getAttribute('aria-checked')).toBe('true');
    (rows[0] as HTMLButtonElement).click();
    expect(setStrategy).toHaveBeenCalledWith('link');
    // Choosing closes the popover.
    await flush();
    expect(view.dom.querySelector('.au-md-imgpop')).toBeNull();
    view.destroy();
  });

  it('disables the assetFolder row when no store is wired', async () => {
    const view = setup({ strategy: () => 'link' });
    view.dispatch({ effects: requestImageStrategyPopover.of() });
    await flush();
    const rows = view.dom.querySelectorAll<HTMLButtonElement>('.au-md-imgpop__row');
    expect(rows[2]?.disabled).toBe(true);
    view.destroy();
  });
});

// ---------------------------------------------------------------------------
// Drag-and-drop gestures (indicator + drop insertion)
// ---------------------------------------------------------------------------

const dragEvent = (
  type: 'dragover' | 'dragleave' | 'dragend' | 'drop',
  props: {
    files?: File[];
    types?: string[];
    clientX?: number;
    clientY?: number;
    relatedTarget?: EventTarget | null;
  } = {},
): Event => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const dataTransfer =
    props.files === undefined && props.types === undefined
      ? null
      : { files: props.files ?? [], types: props.types ?? ['Files'], dropEffect: 'none' };
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  Object.defineProperty(event, 'clientX', { value: props.clientX ?? 0 });
  Object.defineProperty(event, 'clientY', { value: props.clientY ?? 0 });
  Object.defineProperty(event, 'relatedTarget', { value: props.relatedTarget ?? null });
  return event;
};

describe('imageInsert drag-and-drop', () => {
  const chipText = (view: EditorView): string => view.dom.querySelector('.au-md-imgdrop__chip')?.textContent ?? '∅';

  it('dragover with files shows the consequence chip; dragend clears it', () => {
    const view = setup({ strategy: () => 'assetFolder', putAsset: () => Promise.reject(new Error('n/a')) });
    view.contentDOM.dispatchEvent(dragEvent('dragover', { types: ['Files'] }));
    expect(chipText(view)).toBe('→ .assets/ · de-dupes');
    // A second identical dragover is a no-op (no re-dispatch churn).
    view.contentDOM.dispatchEvent(dragEvent('dragover', { types: ['Files'] }));
    expect(chipText(view)).toBe('→ .assets/ · de-dupes');
    view.contentDOM.dispatchEvent(dragEvent('dragend'));
    expect(chipText(view)).toBe('');
    view.destroy();
  });

  it('the indicator position maps through document changes mid-drag', () => {
    const view = setup({ strategy: () => 'dataURI' });
    view.contentDOM.dispatchEvent(dragEvent('dragover', { types: ['Files'] }));
    expect(chipText(view)).toBe('→ inline · travels with the text');
    // A concurrent edit (e.g. a sync patch) re-maps the indicator instead of
    // dropping it.
    view.dispatch({ changes: { from: 0, insert: 'x' } });
    expect(chipText(view)).toBe('→ inline · travels with the text');
    view.destroy();
  });

  it('dragover without Files falls through (text drags keep CM behavior)', () => {
    const view = setup({ strategy: () => 'dataURI' });
    view.contentDOM.dispatchEvent(dragEvent('dragover', { types: ['text/plain'] }));
    expect(chipText(view)).toBe('');
    view.destroy();
  });

  it('dragleave clears only when the pointer truly left the editor', () => {
    const view = setup({ strategy: () => 'dataURI' });
    view.contentDOM.dispatchEvent(dragEvent('dragover', { types: ['Files'] }));
    expect(chipText(view)).toBe('→ inline · travels with the text');
    // Leaving toward a child keeps the indicator.
    view.contentDOM.dispatchEvent(dragEvent('dragleave', { relatedTarget: view.contentDOM }));
    expect(chipText(view)).toBe('→ inline · travels with the text');
    // Leaving the editor entirely clears it.
    view.contentDOM.dispatchEvent(dragEvent('dragleave', { relatedTarget: document.body }));
    expect(chipText(view)).toBe('');
    view.destroy();
  });

  it('drop under link references the dropped file by name', async () => {
    const view = setup({ strategy: () => 'link' });
    const file = new File([new Uint8Array([1])], 'diagram v2.png', { type: 'image/png' });
    view.contentDOM.dispatchEvent(dragEvent('dragover', { types: ['Files'] }));
    view.contentDOM.dispatchEvent(dragEvent('drop', { files: [file] }));
    await flush();
    // jsdom's zero-size layout resolves the drop point to pos 0 — before "hello".
    expect(view.state.doc.toString()).toBe('![diagram v2](diagram%20v2.png)\nhello');
    view.destroy();
  });

  it('drop with no image files falls through to CM (no image line inserted)', async () => {
    const view = setup({ strategy: () => 'link' });
    const file = new File(['x'], 'a.txt', { type: 'text/plain' });
    view.contentDOM.dispatchEvent(dragEvent('drop', { files: [file] }));
    await flush();
    // CM's own drop handler may insert the text file's CONTENT — our handler
    // declined the event, so no markdown image line appears.
    expect(view.state.doc.toString()).not.toContain('![');
    view.destroy();
  });

  it('a nameless pasted file gets the "image" alt and inserts inline', async () => {
    const view = setup({ strategy: () => 'dataURI' });
    const file = new File([new Uint8Array([104, 105])], '', { type: 'image/png' });
    view.contentDOM.dispatchEvent(pasteEvent([file]));
    await flush();
    expect(view.state.doc.toString()).toBe('hello\n![image](data:image/png;base64,aGk=)');
    view.destroy();
  });

  it('a failing put surfaces through onError and inserts nothing', async () => {
    const boom = new Error('ledger down');
    const onError = vi.fn();
    const view = setup({
      strategy: () => 'assetFolder',
      putAsset: () => Promise.reject(boom),
      onError,
    });
    const file = new File([new Uint8Array([1])], 'pic.png', { type: 'image/png' });
    view.contentDOM.dispatchEvent(pasteEvent([file]));
    await flush();
    expect(onError).toHaveBeenCalledWith(boom);
    expect(view.state.doc.toString()).toBe('hello');
    view.destroy();
  });
});

// ---------------------------------------------------------------------------
// Popover completing a pending gesture
// ---------------------------------------------------------------------------

describe('imageInsert popover with a pending paste', () => {
  it('opens on raw-byte paste under link; the chosen row completes the insert', async () => {
    const setStrategy = vi.fn();
    const view = setup({ strategy: () => 'link', setStrategy });
    const file = new File([new Uint8Array([104, 105])], '', { type: 'image/png' });
    view.contentDOM.dispatchEvent(pasteEvent([file]));
    await flush();
    const rows = view.dom.querySelectorAll<HTMLButtonElement>('.au-md-imgpop__row');
    expect(rows).toHaveLength(3);
    rows[1]?.click(); // Inside the text (dataURI)
    await flush();
    expect(setStrategy).toHaveBeenCalledWith('dataURI');
    expect(view.state.doc.toString()).toBe('hello\n![image](data:image/png;base64,aGk=)');
    expect(view.dom.querySelector('.au-md-imgpop')).toBeNull();
    view.destroy();
  });

  it('an explicit link choice never re-prompts — it references the file name', async () => {
    const view = setup({ strategy: () => 'link' });
    const file = new File([new Uint8Array([1])], 'pic.png', { type: 'image/png' });
    view.contentDOM.dispatchEvent(pasteEvent([file]));
    await flush();
    const rows = view.dom.querySelectorAll<HTMLButtonElement>('.au-md-imgpop__row');
    rows[0]?.click(); // Link
    await flush();
    expect(view.state.doc.toString()).toBe('hello\n![pic](pic.png)');
    view.destroy();
  });

  it('link with a nameless file inserts an empty reference (nothing to point at)', async () => {
    const view = setup({ strategy: () => 'link' });
    const file = new File([new Uint8Array([1])], '', { type: 'image/png' });
    view.contentDOM.dispatchEvent(pasteEvent([file]));
    await flush();
    view.dom.querySelectorAll<HTMLButtonElement>('.au-md-imgpop__row')[0]?.click(); // Link
    await flush();
    expect(view.state.doc.toString()).toBe('hello\n![image]()');
    view.destroy();
  });

  it('Escape closes the popover without inserting', async () => {
    const view = setup({ strategy: () => 'link' });
    const file = new File([new Uint8Array([1])], 'pic.png', { type: 'image/png' });
    view.contentDOM.dispatchEvent(pasteEvent([file]));
    await flush();
    const pop = view.dom.querySelector<HTMLElement>('.au-md-imgpop');
    expect(pop).not.toBeNull();
    pop?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush();
    expect(view.dom.querySelector('.au-md-imgpop')).toBeNull();
    expect(view.state.doc.toString()).toBe('hello');
    view.destroy();
  });

  it('non-button mousedown inside the popover is swallowed (keeps editor focus)', async () => {
    const view = setup({ strategy: () => 'link' });
    view.dispatch({ effects: requestImageStrategyPopover.of() });
    await flush();
    const header = view.dom.querySelector<HTMLElement>('.au-md-imgpop__header');
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    header?.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    view.destroy();
  });
});

// ---------------------------------------------------------------------------
// The non-gesture entry (S4-4 / gap 11) and the chip on every path (S4-6)
// ---------------------------------------------------------------------------

describe('imageInsert — the consequence chip is not a pointer feature (S4-6)', () => {
  const chipText = (view: EditorView): string => view.dom.querySelector('.au-md-imgdrop__chip')?.textContent ?? '∅';

  it('a PASTE states the commit before committing, then clears', async () => {
    const view = setup({ strategy: () => 'dataURI' });
    const file = new File([new Uint8Array([104, 105])], 'pic.png', { type: 'image/png' });
    view.contentDOM.dispatchEvent(pasteEvent([file]));
    // Before: the chip is up and the document is untouched.
    expect(chipText(view)).toBe('→ inline · travels with the text');
    expect(view.state.doc.toString()).toBe('hello');
    await flush();
    // After: the commit landed and the statement about it comes down.
    expect(view.state.doc.toString()).toBe('hello\n![pic](data:image/png;base64,aGk=)');
    expect(chipText(view)).toBe('');
    view.destroy();
  });

  it('a paste that will flip to the asset store says SO, in the chip', async () => {
    const putAsset = vi.fn((_bytes: Uint8Array, ext: string) =>
      Promise.resolve({ asset: { shortName: `9f31c2ae.${ext}` }, deduped: false }),
    );
    const view = setup({ strategy: () => 'dataURI', putAsset, maxInlineBytes: 1 });
    const file = new File([new Uint8Array([104, 105])], 'big.png', { type: 'image/png' });
    view.contentDOM.dispatchEvent(pasteEvent([file]));
    expect(chipText(view)).toBe('→ .assets/ · too large to inline');
    await flush();
    expect(view.state.doc.toString()).toBe('hello\n![big](.assets/9f31c2ae.png)');
    view.destroy();
  });

  it('insertImageFiles inserts at the caret — no drag, no dialog (gap 11)', async () => {
    const view = setup({ strategy: () => 'dataURI' });
    const file = new File([new Uint8Array([104, 105])], 'pic.png', { type: 'image/png' });
    view.dispatch({ effects: insertImageFiles.of({ files: [file] }) });
    expect(chipText(view)).toBe('→ inline · travels with the text');
    await flush();
    expect(view.state.doc.toString()).toBe('hello\n![pic](data:image/png;base64,aGk=)');
    expect(chipText(view)).toBe('');
    view.destroy();
  });

  it('a picked file under link is referenced by name and never prompts', async () => {
    const view = setup({ strategy: () => 'link' });
    const file = new File([new Uint8Array([1])], 'diagram v2.png', { type: 'image/png' });
    view.dispatch({ effects: insertImageFiles.of({ files: [file], pos: 0 }) });
    expect(chipText(view)).toBe('→ reference only · bytes stay out');
    await flush();
    expect(view.dom.querySelector('.au-md-imgpop')).toBeNull();
    expect(view.state.doc.toString()).toBe('![diagram v2](diagram%20v2.png)\nhello');
    view.destroy();
  });

  it('a pick of nothing is a no-op', () => {
    const view = setup({ strategy: () => 'dataURI' });
    view.dispatch({ effects: insertImageFiles.of({ files: [] }) });
    expect(chipText(view)).toBe('');
    expect(view.state.doc.toString()).toBe('hello');
    view.destroy();
  });

  it('a pending pick position maps through a concurrent change', () => {
    const changes = ChangeSet.of({ from: 0, insert: 'xx' }, 5);
    const at = insertImageFiles.of({ files: [], pos: 3 }).map(changes);
    expect(at?.value.pos).toBe(5);
    // No position to map is left alone (the caret is read at insert time).
    const atCaret = insertImageFiles.of({ files: [] });
    expect(atCaret.map(changes)?.value.pos).toBeUndefined();
  });
});

describe('createImageInsertHost', () => {
  it('reads late-wired deps live and persists strategy changes', async () => {
    const host = createImageInsertHost('assetFolder');
    expect(host.options.putAsset).toBeUndefined();
    const persist = vi.fn();
    const putAsset = vi.fn(() => Promise.resolve({ asset: { shortName: 'aaaaaaaa.png' }, deduped: false }));
    host.wire({ putAsset, persist });
    expect(host.options.putAsset).toBe(putAsset);
    host.options.setStrategy?.('link');
    expect(persist).toHaveBeenCalledWith('link');
    expect(host.getStrategy()).toBe('link');
    // Seeding from the persisted setting does NOT echo back into persistence.
    host.seedStrategy('dataURI');
    expect(host.getStrategy()).toBe('dataURI');
    expect(persist).toHaveBeenCalledTimes(1);
    await expect(host.options.putAsset?.(new Uint8Array([1]), 'png')).resolves.toMatchObject({ deduped: false });
  });
});
