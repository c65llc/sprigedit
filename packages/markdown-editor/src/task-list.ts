// GFM task-list model for the rendered editor modes (#689) — now a thin
// re-export of the shared model that lives in the Rust editor core
// (`crates/amicus-editor`'s `task_list` module, unified in #1127). The line
// probe / block detection / checkbox toggle used to be hand-ported here AND in
// Swift (`RichPresentation.swift`) AND a third dialect in `block_toggle.rs`,
// kept identical by hand; those copies are gone — there is now ONE
// implementation, bridged to web via `@sprigedit/editor` (over `@sprigedit/editor-wasm`)
// and to Apple/Android via UniFFI, exactly like `segment` / `parseGfmTable`.
//
// The exported names + signatures are unchanged so `task-list-widget.ts`,
// `rich-mode.ts`, and `visual-mode.ts` keep importing them verbatim. Requires
// the host app to have called `@sprigedit/editor`'s `initEditorCore()` at boot (it
// already does — Visual/Rich mode's `segment` has the same requirement), which
// holds at every call site (these run only while the editor is mounted). The
// dialect contract is documented on the Rust `task_list` module.

export { isTaskLine, parseTaskList, toggleTaskLine, type TaskListItem } from '@sprigedit/editor';
