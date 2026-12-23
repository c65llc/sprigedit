// GFM pipe-table model for Visual / Rich mode — now a thin re-export of the
// shared model that lives in the Rust editor core (`crates/amicus-editor`'s
// `table` module, ADR 0017 decision 3, #722). The parse / serialize / structural
// edit logic used to be hand-ported here (#564) AND in Swift
// (the Apple app's `GfmTable.swift`, #537), kept identical by parallel
// fixtures; both copies are gone — there is now ONE implementation, bridged to
// web via `@sprigedit/editor` (over `@sprigedit/editor-wasm`) and to Apple/Android via
// UniFFI, exactly like `segment` / `highlightSpans` / `toggleInline`.
//
// The exported names + signatures are unchanged so `table-widget.ts`,
// `rich-mode.ts`, `visual-mode.ts` and this package's barrel keep importing them
// verbatim. Requires the host app to have called `@sprigedit/editor`'s
// `initEditorCore()` at boot (it already does — Visual/Rich mode's `segment` has
// the same requirement), which holds at every call site (these run only while
// the editor is mounted). The dialect + canonical-form contract is documented on
// the Rust `table` module.

export {
  parseGfmTable,
  serializeGfmTable,
  displayWidth,
  setCell,
  insertRow,
  deleteRow,
  insertColumn,
  deleteColumn,
  setColumnAlign,
  moveRow,
  moveColumn,
  type GfmTable,
  type TableAlign,
} from '@sprigedit/editor';
