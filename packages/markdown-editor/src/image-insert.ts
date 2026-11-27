// CM6 image insertion (B1, #1620/#1622) — the net-new paste + drag-drop
// surface. Desktop insertion is GESTURE-ONLY (image-handling extraction Res
// 1): no dialog, no dropzone overlay, no library. During a file drag the
// editor shows a 2px accent insertion line (the text caret's cousin: line +
// 8px head dot) at the exact insertion point, with a consequence chip that
// states what commit will do BEFORE it happens (`→ .assets/ · de-dupes`).
// ⌘V paste is the identical path. On commit the markdown gains exactly one
// line per image: `![freeze-flow](.assets/9f31c2ae.png)`.
//
// Strategy (#1622): `link` (a reference only — bytes never enter anything),
// `dataURI` (inline base64), `assetFolder` (content-addressed via the injected
// asset pipeline). The silent guardrail (Res 4): a `dataURI` insert above
// `maxInlineBytes` flips to `assetFolder` when a store is wired, stating
// itself in the same chip — no modal, no toast. When a strategy can't be
// honored (pasting raw bytes under `link`), the 360px strategy popover (Res
// 3 — the strategy's ENTIRE UI) opens instead; its choice also persists as
// the app default via `setStrategy`.
//
// Res 1 still stands for the desktop — no dialog, no dropzone overlay, no
// library. What 027 slice 4 · S4-4 adds is an entry for the input classes that
// cannot perform the gesture at all: `insertImageFiles` takes files a host
// already holds (a file input, a share sheet, a menu-bar Insert ▸ Image) and
// runs them down the identical path, planning and chip included. And per S4-6
// the consequence chip is not a pointer feature: every path states the commit
// before committing, not just the one that can hover.

import { EditorView, ViewPlugin, showTooltip } from '@codemirror/view';
import type { Tooltip, TooltipView, ViewUpdate } from '@codemirror/view';
import { StateEffect, StateField } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import type { ImageEmbedStrategy } from './asset-src';
import type { ImageInsertOptions } from './image-insert-host';
import './image-insert.css';
import { prepareImage } from './image-prepare';

export type { ImageEmbedStrategy } from './asset-src';
export { createImageInsertHost } from './image-insert-host';
export type { AssetPutFn, ImageInsertHost, ImageInsertOptions } from './image-insert-host';

const DEFAULT_MAX_INLINE_BYTES = 96 * 1024;

// ---------------------------------------------------------------------------
// Pure decision + formatting helpers (exported for unit tests)
// ---------------------------------------------------------------------------

/** Mirrors the ledger's extension normalization for browser MIME types. */
export const extForImageMime = (mime: string): string | null => {
  switch (mime.toLowerCase()) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpg';
    case 'image/gif':
      return 'gif';
    case 'image/webp':
      return 'webp';
    case 'image/svg+xml':
      return 'svg';
    case 'image/heic':
    case 'image/heif':
      return 'heic';
    default:
      return null;
  }
};

/** The image files on a data transfer (paste clipboard or drop payload). */
export const imageFilesFrom = (dt: DataTransfer | null): File[] =>
  dt === null ? [] : Array.from(dt.files).filter((f) => extForImageMime(f.type) !== null);

/** True while a drag COULD drop image files (files aren't readable mid-drag). */
export const dragCarriesFiles = (dt: DataTransfer | null): boolean => dt !== null && dt.types.includes('Files');

/**
 * Alt text derived from a file name: extension off, link-breaking chars out.
 *
 * `\` is neutralized alongside the brackets and parens, not escaped (#2728).
 * A backslash is a legal filename character on macOS and Linux and a browser
 * puts it into `File.name` verbatim, so `foo\.png` would otherwise write
 * `![foo\](.assets/foo.png)` — `\]` is an escaped LITERAL bracket, the label
 * never closes, and the core stops classifying the block as a standalone image
 * (`is_standalone_image`, `crates/amicus-editor/src/rich_projection.rs`), so
 * the widget silently disappears. Blanking rather than escaping as `\\` is
 * the same call the Swift and Kotlin mirrors take: this function's contract is
 * "neutralize what would break the reference", and a sanitizer that escapes one
 * dangerous class while blanking the others is harder to reason about.
 */
export const altFromFileName = (name: string): string => {
  const stem = name.replace(/\.[^.]+$/, '');
  const cleaned = stem
    .replace(/[[\]()\n\r\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned === '' ? 'image' : cleaned;
};

/** One markdown image line. Spaces in the target are %-escaped, not bracketed. */
export const imageMarkdown = (alt: string, target: string): string => `![${alt}](${target.replace(/ /g, '%20')})`;

/** How one gesture resolves: the effective action + the chip that states it. */
export interface InsertPlan {
  /** What actually happens (after guardrails/availability). */
  readonly action: ImageEmbedStrategy | 'prompt';
  /** The consequence chip copy shown at the insertion point pre-commit. */
  readonly chip: string;
}

/**
 * Resolve a gesture against the active strategy (pure — unit-tested):
 *   - `assetFolder` without a wired store degrades to `dataURI`;
 *   - `dataURI` above the guardrail flips to `assetFolder` when it can,
 *     stating itself (Res 4 — silent + self-stating);
 *   - `link` needs a referenceable name — a drop or a pick has the file's
 *     name, a paste of raw bytes does not, which opens the strategy popover
 *     (`prompt`).
 */
export const planInsert = (opts: {
  strategy: ImageEmbedStrategy;
  /** `pick` is the non-gesture path (S4-4): a host-supplied file, so named. */
  source: 'paste' | 'drop' | 'pick';
  byteLen: number;
  hasPut: boolean;
  maxInlineBytes: number;
}): InsertPlan => {
  const { strategy, source, byteLen, hasPut, maxInlineBytes } = opts;
  if (strategy === 'assetFolder') {
    if (hasPut) return { action: 'assetFolder', chip: '→ .assets/ · de-dupes' };
    return { action: 'dataURI', chip: '→ inline · no asset store' };
  }
  if (strategy === 'dataURI') {
    if (byteLen > maxInlineBytes && hasPut) {
      return { action: 'assetFolder', chip: '→ .assets/ · too large to inline' };
    }
    return { action: 'dataURI', chip: '→ inline · travels with the text' };
  }
  // link: a drop or a pick carries the file's own name to reference; pasted
  // raw bytes have nothing to link to — ask.
  if (source === 'drop' || source === 'pick') return { action: 'link', chip: '→ reference only · bytes stay out' };
  return { action: 'prompt', chip: '→ choose how to insert' };
};

const toBase64 = (bytes: Uint8Array): string => {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
};

/** The `data:` URI for image bytes. */
export const dataUriFor = (bytes: Uint8Array, mime: string): string => `data:${mime};base64,${toBase64(bytes)}`;

/**
 * Splice `line` in as its own block at `pos` (clamped), padding with newlines
 * only where needed so the result is one image-only paragraph — the shape the
 * rich-mode hybrid widget renders. Leaves the caret just after the line.
 */
export const insertOwnLine = (view: EditorView, pos: number, line: string): void => {
  const doc = view.state.doc;
  const at = Math.min(Math.max(pos, 0), doc.length);
  const before = at > 0 ? doc.sliceString(at - 1, at) : '\n';
  const after = at < doc.length ? doc.sliceString(at, at + 1) : '\n';
  const prefix = before === '\n' ? '' : '\n';
  const suffix = after === '\n' ? '' : '\n';
  const insert = `${prefix}${line}${suffix}`;
  view.dispatch({
    changes: { from: at, insert },
    selection: { anchor: at + prefix.length + line.length },
    userEvent: 'input.paste.image',
  });
};

// ---------------------------------------------------------------------------
// Drop indicator (the 2px accent line + head dot + consequence chip)
// ---------------------------------------------------------------------------

interface IndicatorState {
  readonly pos: number;
  readonly chip: string;
}

const setIndicator = StateEffect.define<IndicatorState | null>();

const indicatorField = StateField.define<IndicatorState | null>({
  create: () => null,
  update(value, tr) {
    let next = value;
    for (const effect of tr.effects) if (effect.is(setIndicator)) next = effect.value;
    if (next !== null && tr.docChanged) next = { ...next, pos: tr.changes.mapPos(next.pos) };
    return next;
  },
});

interface IndicatorGeometry {
  readonly top: number;
  readonly left: number;
  readonly width: number;
}

/**
 * Draws the indicator as an absolutely positioned overlay on the editor.
 * `update` may not read the editor layout (CM throws), so it only syncs the
 * chip copy/visibility and defers geometry to a `requestMeasure` round.
 */
const indicatorPlugin = ViewPlugin.fromClass(
  class {
    private readonly dom: HTMLElement;
    private readonly line: HTMLElement;
    private readonly chip: HTMLElement;
    private readonly positionRequest: {
      read: (view: EditorView) => IndicatorGeometry | null;
      write: (geometry: IndicatorGeometry | null) => void;
      key: unknown;
    };

    constructor(private readonly view: EditorView) {
      this.dom = document.createElement('div');
      this.dom.className = 'au-md-imgdrop';
      this.dom.setAttribute('aria-hidden', 'true');
      this.line = document.createElement('div');
      this.line.className = 'au-md-imgdrop__line';
      this.chip = document.createElement('span');
      this.chip.className = 'au-md-imgdrop__chip';
      this.dom.append(this.line, this.chip);
      this.dom.style.display = 'none';
      view.dom.appendChild(this.dom);
      this.positionRequest = {
        key: this,
        read: (v) => {
          const state = v.state.field(indicatorField, false) ?? null;
          if (state === null) return null;
          // Position at the top of the line the drop would insert before.
          const coords = v.coordsAtPos(Math.min(state.pos, v.state.doc.length));
          if (coords === null) return null;
          const editorRect = v.dom.getBoundingClientRect();
          const contentRect = v.contentDOM.getBoundingClientRect();
          return {
            top: coords.top - editorRect.top - 3,
            left: contentRect.left - editorRect.left,
            width: contentRect.width,
          };
        },
        write: (geometry) => {
          if (geometry === null) {
            this.dom.style.display = 'none';
            return;
          }
          this.dom.style.display = '';
          this.dom.style.top = `${geometry.top}px`;
          this.dom.style.left = `${geometry.left}px`;
          this.dom.style.width = `${geometry.width}px`;
        },
      };
    }

    update(u: ViewUpdate): void {
      const state = u.state.field(indicatorField, false) ?? null;
      if (state === null) {
        this.dom.style.display = 'none';
        this.chip.textContent = '';
        return;
      }
      this.chip.textContent = state.chip;
      this.view.requestMeasure(this.positionRequest);
    }

    destroy(): void {
      this.dom.remove();
    }
  },
);

// ---------------------------------------------------------------------------
// Strategy popover (the 360px "Insert images as" panel — Res 3)
// ---------------------------------------------------------------------------

interface PendingInsert {
  readonly pos: number;
  readonly files: readonly File[];
}

interface PopoverRequest {
  readonly pos: number;
  /** Present when the popover must complete a gesture; absent when it only sets the default. */
  readonly pending: PendingInsert | null;
}

/**
 * Open the strategy popover at the caret with no pending payload — the
 * toolbar/settings path: choosing a row persists the app default and closes.
 */
export const requestImageStrategyPopover = StateEffect.define<void>();

const openPopover = StateEffect.define<PopoverRequest>();
const closePopover = StateEffect.define<void>();

interface RowSpec {
  readonly strategy: ImageEmbedStrategy;
  readonly label: string;
  readonly suffix: string;
  readonly description: string;
}

/** The three rows, plain words first / dot-notation second (extraction §2·1b). */
export const STRATEGY_ROWS: readonly RowSpec[] = [
  {
    strategy: 'link',
    label: 'Link',
    suffix: '.link · edit default',
    description: 'A reference only. The file stays plain, portable text — bytes never enter it.',
  },
  {
    strategy: 'dataURI',
    label: 'Inside the text',
    suffix: '.dataURI',
    description: 'Travels with the words. Best for small, one-off images; grows the document.',
  },
  {
    strategy: 'assetFolder',
    label: 'Asset folder',
    suffix: '.assetFolder · wiki + sosta default',
    description: 'Bytes land in a hidden .assets/ folder, named by content — identical images stored once.',
  },
];

// ---------------------------------------------------------------------------
// The non-gesture entry (027 slice 4 · S4-4, inventory gap 11)
// ---------------------------------------------------------------------------

/** The payload of {@link insertImageFiles}. */
export interface InsertImageFilesRequest {
  /** The images to insert, in order. An empty array is a no-op. */
  readonly files: readonly File[];
  readonly cropSquare?: boolean;
  /** Where to insert. Defaults to the caret — there is no pointer to ask. */
  readonly pos?: number | undefined;
}

/**
 * Insert images the host already holds — a file input, a share sheet, a
 * menu-bar Insert ▸ Image. Drag is a pointer gesture; touch and keyboard have
 * no way to perform it, and S4-4 makes that a defect rather than a limit.
 *
 * `view.dispatch({ effects: insertImageFiles.of({ files }) })`. It routes into
 * the same planner as paste and drop, so the strategy, the silent guardrail,
 * the popover fallback and the consequence chip are all identical — the source
 * is `pick`, which (like a drop, unlike a paste) carries the file's own name
 * and therefore never has to ask what to link to.
 */
export const insertImageFiles = StateEffect.define<InsertImageFilesRequest>({
  map: (request, change) => (request.pos === undefined ? request : { ...request, pos: change.mapPos(request.pos) }),
});

// ---------------------------------------------------------------------------
// The extension
// ---------------------------------------------------------------------------

/**
 * The image paste/drop extension. Wire with the host's strategy accessors and
 * (optionally) the asset pipeline's `put`; add to `markdownEditorExtensions`
 * via the `imageInsert` option.
 */
export const imageInsert = (options: ImageInsertOptions): Extension => {
  const maxInline = Math.min(options.maxInlineBytes ?? DEFAULT_MAX_INLINE_BYTES, DEFAULT_MAX_INLINE_BYTES);
  const hasPut = (): boolean => options.putAsset !== undefined;
  const destroyed = new WeakSet<EditorView>();
  const lifecycle = ViewPlugin.fromClass(
    class {
      constructor(readonly view: EditorView) {}
      destroy(): void {
        destroyed.add(this.view);
      }
    },
  );

  /** Insert `files` at `pos` under `action` (never 'prompt'). Best-effort per file. */
  const performInsert = async (
    view: EditorView,
    pos: number,
    files: readonly File[],
    action: ImageEmbedStrategy,
    cropSquare = false,
  ) => {
    let at = pos;
    action = options.managed ? 'assetFolder' : action;
    for (const file of files) {
      try {
        const alt = altFromFileName(file.name === '' ? 'image' : file.name);
        let target: string;
        if (action === 'link') {
          // A reference only: the file's own (relative) name, as typed/dropped.
          target = file.name === '' ? '' : file.name;
        } else {
          if (options.managed && options.putAsset === undefined)
            throw new Error('Image storage is unavailable. Please try again.');
          const prepared = await prepareImage(file, 2048, action === 'assetFolder', cropSquare);
          let bytes = new Uint8Array(await prepared.arrayBuffer());
          let mime = prepared.type;
          if (action === 'dataURI' && bytes.length > maxInline) {
            for (const dimension of [1024, 512, 256]) {
              const reduced = await prepareImage(file, dimension, false, cropSquare);
              bytes = new Uint8Array(await reduced.arrayBuffer());
              mime = reduced.type;
              if (bytes.length <= maxInline) break;
            }
          }
          if (action === 'assetFolder' && options.putAsset !== undefined) {
            const ext = extForImageMime(prepared.type) ?? 'png';
            const result = await options.putAsset(bytes, ext);
            target = `.assets/${result.asset.shortName}`;
          } else {
            if (bytes.length > maxInline)
              throw new Error('This image is too large to embed. Reduce its size or choose the asset folder.');
            target = dataUriFor(bytes, mime);
          }
        }
        if (destroyed.has(view)) return;
        view.dom.querySelector('.au-md-image-error')?.remove();
        const line = imageMarkdown(alt, target);
        insertOwnLine(view, at, line);
        at = view.state.selection.main.head;
      } catch (error) {
        if (destroyed.has(view)) return;
        options.onError?.(error);
        view.dom.querySelector('.au-md-image-error')?.remove();
        const status = document.createElement('div');
        status.className = 'au-md-image-error';
        status.setAttribute('role', 'alert');
        const message = document.createElement('span');
        message.textContent = error instanceof Error ? error.message : 'Could not add this image.';
        status.append(message);
        const retry = (label: string, nextAction: ImageEmbedStrategy, crop: boolean): void => {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = label;
          button.onclick = () => {
            status.remove();
            void performInsert(view, view.state.selection.main.head, [file], nextAction, crop);
          };
          status.append(button);
        };
        retry('Crop and reduce', action, true);
        if (options.putAsset !== undefined) retry('Use image storage', 'assetFolder', false);
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.textContent = 'Dismiss';
        dismiss.onclick = () => status.remove();
        status.append(dismiss);
        view.dom.append(status);
      }
    }
    if (!destroyed.has(view)) view.focus();
  };

  const clearIndicator = (view: EditorView): void => {
    if (destroyed.has(view)) return;
    if ((view.state.field(indicatorField, false) ?? null) !== null) {
      view.dispatch({ effects: setIndicator.of(null) });
    }
  };

  /** The line-boundary insertion point nearest the pointer. */
  const dropPos = (view: EditorView, event: DragEvent): number => {
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos === null) return view.state.doc.length;
    const line = view.state.doc.lineAt(pos);
    // Nearer the top half of the line inserts before it, else after.
    const coords = view.coordsAtPos(line.from);
    if (coords !== null && event.clientY > (coords.top + coords.bottom) / 2 && line.to < view.state.doc.length) {
      return line.to + 1;
    }
    return line.from;
  };

  // -- popover field ---------------------------------------------------------

  const buildPopover = (view: EditorView, request: PopoverRequest): TooltipView => {
    const dom = document.createElement('div');
    dom.className = 'au-md-imgpop';
    dom.setAttribute('role', 'dialog');
    dom.setAttribute('aria-label', 'Insert images as');

    const header = document.createElement('div');
    header.className = 'au-md-imgpop__header';
    header.textContent = 'Insert images as';
    dom.appendChild(header);

    const active = options.getStrategy();
    for (const row of STRATEGY_ROWS.filter((row) => !options.managed || row.strategy === 'assetFolder')) {
      const disabled = row.strategy === 'assetFolder' && !hasPut();
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'au-md-imgpop__row';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', row.strategy === active ? 'true' : 'false');
      btn.dataset.strategy = row.strategy;
      if (row.strategy === active) btn.classList.add('au-md-imgpop__row--selected');
      if (disabled) btn.disabled = true;

      const radio = document.createElement('span');
      radio.className = 'au-md-imgpop__radio';
      radio.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span');
      text.className = 'au-md-imgpop__text';
      const title = document.createElement('span');
      title.className = 'au-md-imgpop__title';
      const label = document.createElement('span');
      label.className = 'au-md-imgpop__label';
      label.textContent = row.label;
      const suffix = document.createElement('span');
      suffix.className = 'au-md-imgpop__suffix';
      suffix.textContent = row.suffix;
      title.append(label, suffix);
      const desc = document.createElement('span');
      desc.className = 'au-md-imgpop__desc';
      desc.textContent = row.description;
      text.append(title, desc);
      btn.append(radio, text);

      btn.addEventListener('click', () => {
        options.setStrategy?.(row.strategy);
        view.dispatch({ effects: closePopover.of() });
        if (request.pending !== null) {
          const plan = planInsert({
            strategy: row.strategy,
            source: 'drop', // an explicit choice never re-prompts
            byteLen: Math.max(...request.pending.files.map((f) => f.size), 0),
            hasPut: hasPut(),
            maxInlineBytes: maxInline,
          });
          const action = plan.action === 'prompt' ? 'link' : plan.action;
          void performInsert(view, request.pending.pos, request.pending.files, action);
        } else {
          view.focus();
        }
      });
      dom.appendChild(btn);
    }

    dom.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        view.dispatch({ effects: closePopover.of() });
        view.focus();
      }
      event.stopPropagation();
    });
    // Keep chrome clicks from blurring the editor mid-choice.
    dom.addEventListener('mousedown', (event) => {
      if (!(event.target instanceof HTMLButtonElement)) event.preventDefault();
    });

    return {
      dom,
      mount: () => {
        const selected = dom.querySelector<HTMLButtonElement>('.au-md-imgpop__row--selected');
        (selected ?? dom.querySelector<HTMLButtonElement>('.au-md-imgpop__row'))?.focus();
      },
    };
  };

  const popoverField = StateField.define<{ tooltip: Tooltip | null }>({
    create: () => ({ tooltip: null }),
    update(value, tr) {
      let next = value;
      for (const effect of tr.effects) {
        if (effect.is(closePopover)) next = { tooltip: null };
        else if (effect.is(openPopover)) {
          const request = effect.value;
          next = {
            tooltip: {
              pos: Math.min(request.pos, tr.state.doc.length),
              above: false,
              strictSide: false,
              create: (view) => buildPopover(view, request),
            },
          };
        } else if (effect.is(requestImageStrategyPopover)) {
          const pos = tr.state.selection.main.head;
          next = {
            tooltip: {
              pos,
              above: false,
              strictSide: false,
              create: (view) => buildPopover(view, { pos, pending: null }),
            },
          };
        }
      }
      return next;
    },
    provide: (f) => showTooltip.from(f, (v) => v.tooltip),
  });

  // -- gesture handlers -------------------------------------------------------

  const handleFiles = (
    view: EditorView,
    pos: number,
    files: readonly File[],
    source: 'paste' | 'drop' | 'pick',
    cropSquare = false,
  ): void => {
    const plan = planInsert({
      strategy: options.managed ? 'assetFolder' : options.getStrategy(),
      source,
      byteLen: Math.max(...files.map((f) => f.size), 0),
      hasPut: hasPut(),
      maxInlineBytes: maxInline,
    });
    if (plan.action === 'prompt') {
      view.dispatch({ effects: openPopover.of({ pos, pending: { pos, files } }) });
      return;
    }
    // S4-6: the consequence chip is not a pointer feature. Every path states
    // the commit at the insertion point BEFORE committing it — a paste and a
    // pick get the same sentence a dragover gets, and it clears when the
    // insert has landed (the indicator maps its own position through the
    // insert, so it stays put while the bytes are being read).
    view.dispatch({ effects: setIndicator.of({ pos, chip: plan.chip }) });
    void performInsert(view, pos, files, plan.action, cropSquare).finally(() => {
      clearIndicator(view);
    });
  };

  // S4-4's non-gesture entry, handled here rather than in a field because the
  // insert reads file bytes: an update listener is the earliest point at which
  // dispatching again is legal (CM's update state is Idle by then).
  const entryListener = EditorView.updateListener.of((update) => {
    for (const tr of update.transactions) {
      for (const effect of tr.effects) {
        if (!effect.is(insertImageFiles)) continue;
        const { files, pos, cropSquare } = effect.value;
        if (files.length === 0) continue;
        handleFiles(update.view, pos ?? update.view.state.selection.main.head, files, 'pick', cropSquare);
      }
    }
  });

  const domHandlers = EditorView.domEventHandlers({
    paste: (event, view) => {
      const files = imageFilesFrom(event.clipboardData);
      if (files.length === 0) return false;
      event.preventDefault();
      handleFiles(view, view.state.selection.main.head, files, 'paste');
      return true;
    },
    dragover: (event, view) => {
      if (!dragCarriesFiles(event.dataTransfer)) return false;
      event.preventDefault();
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'copy';
      const pos = dropPos(view, event);
      const plan = planInsert({
        strategy: options.managed ? 'assetFolder' : options.getStrategy(),
        source: 'drop',
        byteLen: 0, // sizes are unreadable mid-drag; the guardrail re-plans on drop
        hasPut: hasPut(),
        maxInlineBytes: maxInline,
      });
      const current = view.state.field(indicatorField, false) ?? null;
      if (current === null || current.pos !== pos || current.chip !== plan.chip) {
        view.dispatch({ effects: setIndicator.of({ pos, chip: plan.chip }) });
      }
      return true;
    },
    dragleave: (event, view) => {
      // Only clear when the drag truly left the editor (not moved to a child).
      if (event.relatedTarget instanceof Node && view.dom.contains(event.relatedTarget)) return false;
      clearIndicator(view);
      return false;
    },
    dragend: (_event, view) => {
      clearIndicator(view);
      return false;
    },
    drop: (event, view) => {
      const files = imageFilesFrom(event.dataTransfer);
      const indicated = view.state.field(indicatorField, false) ?? null;
      clearIndicator(view);
      if (files.length === 0) return false;
      event.preventDefault();
      handleFiles(view, indicated?.pos ?? dropPos(view, event), files, 'drop');
      return true;
    },
  });

  return [lifecycle, indicatorField, indicatorPlugin, popoverField, domHandlers, entryListener];
};
