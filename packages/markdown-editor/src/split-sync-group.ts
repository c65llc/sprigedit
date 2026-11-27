// The CM6-free half of split-view pane sync (#2178). The app shell creates ONE
// group per split mount and hands it to both `<MarkdownEditor>` panes; the
// heavy controller (CodeMirror-coupled, `./split-sync`) is attached lazily by
// the editor implementation INSIDE the code-split chunk (#740), so importing
// this module — and the package barrel — never pulls the CM6 graph into an
// app's initial bundle.

/** Which side of the split a view is (Visual left · Source right, ruled). */
export type SplitPane = 'visual' | 'source';

/** The host-side handle: caret-owner tracking + the lazily-attached controller. */
export interface SplitSyncGroup {
  /** The current caret owner ('visual' until a pane is touched). */
  activePane: SplitPane;
  /** Host hook: fires when the caret owner changes (accent bar, collapse-to). */
  onActivePane: ((pane: SplitPane) => void) | null;
  /** @internal The CM6-side `SplitPaneSync`, attached on first editor mount. */
  _controller?: unknown;
}

/** One group per split mount (create alongside the split layout state). */
export const createSplitSyncGroup = (): SplitSyncGroup => ({ activePane: 'visual', onActivePane: null });
