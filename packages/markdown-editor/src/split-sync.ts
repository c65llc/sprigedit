// Split-view pane sync (#2178, 011 session 3): follow-the-caret, BLOCK-anchored
// scroll coupling between the Visual and Source panes, plus the counterpart
// band — the passive pane faintly tints the block being edited so the eye
// finds the counterpart line without being pulled. Proportional (percentage)
// locking was rejected by the ruling: markdown block heights diverge (a
// rendered table vs three source lines), so block anchoring stays honest.
//
// Both panes hold the SAME document string (the host relays edits as minimal
// splices tagged `externalSync`), so positions map 1:1 across panes and the
// "document-wide source↔rendered map" is the identity on offsets — geometry
// (coordsAtPos/posAtCoords) is all that differs. The web counterpart of the
// macOS `SplitPaneSync` (#2208).
import { EditorView, Decoration, ViewPlugin } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { StateField, StateEffect, RangeSetBuilder, Annotation } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { externalSync } from './editor-extensions';
import type { SplitPane, SplitSyncGroup } from './split-sync-group';

export type { SplitPane } from './split-sync-group';

/** Re-entrancy window: a programmatic alignment must not echo back (ms). */
export const SCROLL_SUPPRESS_MS = 150;

/**
 * The markdown BLOCK containing `offset`: the contiguous run of non-blank
 * lines around it (blank lines are the block separators). A caret on a blank
 * line anchors to the line itself. Pure — unit-tested directly.
 */
export const blockRangeAt = (text: string, offset: number): { readonly from: number; readonly to: number } => {
  const clamped = Math.max(0, Math.min(offset, text.length));
  // Locate the caret line's bounds.
  const lineFrom = text.lastIndexOf('\n', clamped - 1) + 1;
  const lineEndIndex = text.indexOf('\n', clamped);
  const lineTo = lineEndIndex === -1 ? text.length : lineEndIndex;
  const isBlank = (from: number, to: number): boolean => text.slice(from, to).trim() === '';
  if (isBlank(lineFrom, lineTo)) return { from: lineFrom, to: lineTo };
  // Walk up while the previous line is non-blank.
  let from = lineFrom;
  while (from > 0) {
    const prevFrom = text.lastIndexOf('\n', from - 2) + 1;
    if (isBlank(prevFrom, from - 1)) break;
    from = prevFrom;
    if (prevFrom === 0) break;
  }
  // Walk down while the next line is non-blank.
  let to = lineTo;
  while (to < text.length) {
    const nextTo = text.indexOf('\n', to + 1);
    const nextEnd = nextTo === -1 ? text.length : nextTo;
    if (isBlank(to + 1, nextEnd)) break;
    to = nextEnd;
    if (nextTo === -1) break;
  }
  return { from, to };
};

// The counterpart band: line decorations over the peer caret's block.
const setCounterpartBand = StateEffect.define<{ readonly from: number; readonly to: number } | null>();

const bandLine = Decoration.line({ class: 'cm-au-counterpart' });

const counterpartBandField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (deco, tr) => {
    let next = deco.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setCounterpartBand)) continue;
      if (effect.value === null) {
        next = Decoration.none;
        continue;
      }
      const doc = tr.state.doc;
      const from = Math.min(effect.value.from, doc.length);
      const to = Math.min(effect.value.to, doc.length);
      const builder = new RangeSetBuilder<Decoration>();
      const first = doc.lineAt(from).number;
      const last = doc.lineAt(to).number;
      for (let n = first; n <= last; n++) {
        const line = doc.line(n);
        builder.add(line.from, line.from, bandLine);
      }
      next = builder.finish();
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// Tags the alignment dispatches this controller sends into a pane, so the
// pane's own plugin never treats them as local activity (belt over the
// selectionSet/externalSync checks).
const syncDispatch = Annotation.define<boolean>();

/**
 * The two-pane coupling. The host creates ONE controller per split mount and
 * hands each `<MarkdownEditor>` a create-time `{ controller, pane }`; the
 * extension registers the live view and wires caret + scroll notifications.
 */
export class SplitPaneSync {
  private readonly views = new Map<SplitPane, EditorView>();
  private suppressUntil = 0;
  private active: SplitPane | null = null;
  /** The latest local caret, so a landing relay can re-anchor the band: the
   *  immediate band is computed against the peer's PRE-relay doc (the splice
   *  arrives a React tick later), so it can sit one edit behind until
   *  {@link relayLanded} refreshes it against the converged text. */
  private lastCaret: { readonly pane: SplitPane; readonly head: number } | null = null;
  /** Host hook: the caret owner changed (drives the accent bar / collapse-to). */
  onActivePane: ((pane: SplitPane) => void) | null = null;

  /** The current caret owner ('visual' until a pane is touched). */
  get activePane(): SplitPane {
    return this.active ?? 'visual';
  }

  register(pane: SplitPane, view: EditorView): void {
    this.views.set(pane, view);
  }

  unregister(pane: SplitPane): void {
    this.views.delete(pane);
  }

  private peerOf(pane: SplitPane): EditorView | undefined {
    return this.views.get(pane === 'visual' ? 'source' : 'visual');
  }

  /** A pane took focus: it owns the caret; its own band clears. */
  paneFocused(pane: SplitPane): void {
    if (this.active !== pane) {
      this.active = pane;
      this.onActivePane?.(pane);
    }
    const view = this.views.get(pane);
    view?.dispatch({ effects: setCounterpartBand.of(null), annotations: syncDispatch.of(true) });
  }

  /**
   * The caret moved in `pane` (a genuine local selection change): band the
   * counterpart block in the peer and keep it in view — block-anchored,
   * not pixel-locked.
   */
  caretMoved(pane: SplitPane, head: number): void {
    this.lastCaret = { pane, head };
    if (this.active === null && pane !== 'visual') {
      this.active = pane;
      this.onActivePane?.(pane);
    } else if (this.active !== null && this.active !== pane) {
      this.active = pane;
      this.onActivePane?.(pane);
    }
    const peer = this.peerOf(pane);
    if (peer === undefined) return;
    const block = blockRangeAt(peer.state.doc.toString(), head);
    this.suppressUntil = Date.now() + SCROLL_SUPPRESS_MS;
    peer.dispatch({
      effects: [
        setCounterpartBand.of(block),
        // Keep the active block in view in the passive pane ("follows").
        EditorView.scrollIntoView(Math.min(block.from, peer.state.doc.length), { y: 'nearest', yMargin: 24 }),
      ],
      annotations: syncDispatch.of(true),
    });
  }

  /**
   * A relayed splice just landed in `pane` (the passive side): the two docs
   * have converged, so re-anchor the counterpart band that was computed
   * against the pre-relay text. Deferred a microtask — a view must not be
   * dispatched into from within its own update cycle.
   */
  relayLanded(pane: SplitPane): void {
    const caret = this.lastCaret;
    if (caret === null || caret.pane === pane) return;
    void Promise.resolve().then(() => {
      const view = this.views.get(pane);
      if (view === undefined) return;
      const block = blockRangeAt(view.state.doc.toString(), caret.head);
      this.suppressUntil = Date.now() + SCROLL_SUPPRESS_MS;
      view.dispatch({
        effects: [
          setCounterpartBand.of(block),
          EditorView.scrollIntoView(Math.min(block.from, view.state.doc.length), { y: 'nearest', yMargin: 24 }),
        ],
        annotations: syncDispatch.of(true),
      });
    });
  }

  /**
   * A manual scroll of `pane`: align the peer to the top-most shared block.
   * Ignored inside the re-entrancy window (a programmatic alignment echoing
   * back as a scroll event).
   */
  paneScrolled(pane: SplitPane): void {
    if (Date.now() < this.suppressUntil) return;
    const view = this.views.get(pane);
    const peer = this.peerOf(pane);
    if (view === undefined || peer === undefined) return;
    const rect = view.scrollDOM.getBoundingClientRect();
    // jsdom has no layout — posAtCoords yields null there; sync is a no-op.
    const topPos = view.posAtCoords({ x: rect.left + 1, y: rect.top + 1 }, false);
    if (typeof topPos !== 'number' || Number.isNaN(topPos)) return;
    const block = blockRangeAt(view.state.doc.toString(), topPos);
    this.suppressUntil = Date.now() + SCROLL_SUPPRESS_MS;
    peer.dispatch({
      effects: EditorView.scrollIntoView(Math.min(block.from, peer.state.doc.length), { y: 'start' }),
      annotations: syncDispatch.of(true),
    });
  }

  /** The pane-side extension: registration + caret/scroll notifications + the
   *  counterpart band field. */
  extension(pane: SplitPane): Extension {
    // `this` captured; the plugin instance lifecycle handles (un)registration.
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    const plugin = ViewPlugin.fromClass(
      class {
        private readonly onScroll: () => void;
        private readonly view: EditorView;
        constructor(view: EditorView) {
          this.view = view;
          controller.register(pane, view);
          this.onScroll = () => controller.paneScrolled(pane);
          view.scrollDOM.addEventListener('scroll', this.onScroll);
        }
        update(update: ViewUpdate): void {
          // A relayed splice landed here (the passive side): re-anchor the
          // band now that the two docs have converged.
          if (update.docChanged && update.transactions.some((tr) => tr.annotation(externalSync) === true)) {
            controller.relayLanded(pane);
            return;
          }
          if (!update.selectionSet) return;
          // Only genuine local activity relays: parent-driven reseeds
          // (externalSync) and this controller's own dispatches don't.
          const local = update.transactions.some(
            (tr) => tr.annotation(externalSync) !== true && tr.annotation(syncDispatch) !== true,
          );
          if (!local) return;
          controller.caretMoved(pane, update.state.selection.main.head);
        }
        destroy(): void {
          this.view.scrollDOM.removeEventListener('scroll', this.onScroll);
          controller.unregister(pane);
        }
      },
    );
    return [
      plugin,
      counterpartBandField,
      EditorView.domEventHandlers({
        focus: () => {
          controller.paneFocused(pane);
          return false;
        },
      }),
    ];
  }
}

/** Create-time sync config for `<MarkdownEditor>` (#2178): the host-side
 *  group (CM6-free, from the package barrel) plus which pane this editor is. */
export interface PaneSyncOptions {
  readonly group: SplitSyncGroup;
  readonly pane: SplitPane;
}

/**
 * The group's CM6-side controller, attached on first use (#740 code-split
 * discipline: the class lives in this chunk; the host only ever holds the
 * plain group object). Wires caret-owner changes back onto the group.
 */
export const attachSplitSync = (group: SplitSyncGroup): SplitPaneSync => {
  const existing = group._controller;
  if (existing instanceof SplitPaneSync) return existing;
  const controller = new SplitPaneSync();
  controller.onActivePane = (pane) => {
    group.activePane = pane;
    group.onActivePane?.(pane);
  };
  group._controller = controller;
  return controller;
};
