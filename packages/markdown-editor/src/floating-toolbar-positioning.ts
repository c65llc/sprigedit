// Positioning / geometry for the floating toolbar (#755 split): the
// selection-anchored tooltip placement and the per-platform shortcut-hint
// formatting. Pure derivation from editor state + key strings — no DOM
// construction and no command dispatch.

import { showTooltip } from '@codemirror/view';
import type { Tooltip } from '@codemirror/view';
import { StateEffect, StateField } from '@codemirror/state';
import type { EditorState } from '@codemirror/state';
export { formatKeyHint } from './shortcut-hint';

/**
 * The tooltip anchor geometry for the current main selection, or null on a
 * collapsed selection. Anchors above the selection start; `above` without
 * `strictSide` lets CM's tooltip layer flip it below when the selection sits
 * near the viewport top. `create` is the caller's DOM builder (kept stable so
 * CM matches re-shown tooltips to live ones by identity).
 */
export const tooltipFor = (state: EditorState, create: Tooltip['create']): Tooltip | null => {
  const range = state.selection.main;
  if (range.empty) return null;
  return {
    pos: range.from,
    end: range.to,
    above: true,
    create,
  };
};

/**
 * Set when the editor gains/loses focus (via `EditorView.focusChangeEffect`) so
 * the toolbar field can hide on blur without a view plugin.
 */
export const setToolbarFocus = StateEffect.define<boolean>();

interface ToolbarFieldState {
  /** null until the first focus/blur event (jsdom and pre-interaction states). */
  readonly focused: boolean | null;
  readonly tooltip: Tooltip | null;
}

/**
 * The CM `StateField` that owns toolbar visibility: it tracks focus (via
 * {@link setToolbarFocus}) and re-derives the {@link tooltipFor} anchor as the
 * selection moves, hiding on a real blur. `buildTooltip` is the caller's
 * geometry+DOM builder for the current state.
 */
export const toolbarField = (buildTooltip: (state: EditorState) => Tooltip | null): StateField<ToolbarFieldState> =>
  StateField.define<ToolbarFieldState>({
    create(state) {
      // `focused` starts unknown (null): the toolbar shows on selection until
      // the first real blur — focus events then own visibility.
      return { focused: null, tooltip: buildTooltip(state) };
    },
    update(value, tr) {
      let focused = value.focused;
      for (const effect of tr.effects) if (effect.is(setToolbarFocus)) focused = effect.value;
      if (focused === value.focused && !tr.docChanged && tr.selection === undefined) return value;
      return { focused, tooltip: focused === false ? null : buildTooltip(tr.state) };
    },
    provide: (f) => showTooltip.from(f, (v) => v.tooltip),
  });
