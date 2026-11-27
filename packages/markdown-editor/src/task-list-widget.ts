// The Visual/Rich-mode task-list widget (#689): a `Decoration.replace` block
// widget that shows a GFM task list (`- [ ] foo`) as a real interactive todo
// list — clean checkboxes, not literal `[ ]` text. Mirrors the table widget's
// shape (table-widget.ts): the widget owns its interaction, clicking a checkbox
// toggles that line's `[ ]`↔`[x]` in the block SOURCE through the host's
// source-splice path (the same `replaceSource` seam the TableWidget uses), so
// the round-trip is lossless and offsets after the block stay consistent.
//
// Only the checkbox is interactive; the label is rendered inert (the host's
// sanitized inline HTML) — caret motion into the block still reveals raw source
// for editing the text, the keyboard escape hatch shared with every block kind.
// A toggle never moves the CodeMirror selection, so the block stays *inactive*
// and the update flows through the docChanged path (decorations map, the
// widget's DOM survives), exactly like a table cell commit.

import { WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import { isTaskLine, parseTaskList, toggleTaskLine, type TaskListItem } from './task-list';

/** What the widget needs from the mode extension that hosts it. */
export interface TaskListWidgetHost {
  /** Render one item's inline-markdown label to **sanitized** HTML for display. */
  readonly renderLabel: (text: string) => string;
  /** Replace the block under `dom` with `source` in the document. */
  readonly replaceSource: (view: EditorView, dom: HTMLElement, source: string) => void;
}

/** Build the live task-list DOM for one block. Source is the canonical input. */
export const buildTaskListWidgetDom = (
  view: EditorView,
  source: string,
  items: readonly TaskListItem[],
  host: TaskListWidgetHost,
): HTMLElement => {
  const list = document.createElement('ul');
  list.className = 'cm-tasklist';

  items.forEach((item, index) => {
    const li = document.createElement('li');
    li.className = 'cm-tasklist__item';
    if (item.checked) li.dataset.checked = '';

    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-tasklist__box';
    box.checked = item.checked;
    box.dataset.index = String(index);
    box.setAttribute('aria-label', item.label === '' ? `Task ${index + 1}` : item.label);

    const label = document.createElement('span');
    label.className = 'cm-tasklist__label';
    const html = host.renderLabel(item.label);
    if (html === '') {
      label.textContent = ' ';
    } else {
      // audited-sink: `html` is host.renderLabel(...) — host-sanitized inline HTML (#763).
      label.innerHTML = html;
    }

    li.appendChild(box);
    li.appendChild(label);
    list.appendChild(li);
  });

  // Toggle on mousedown (and swallow it) so the click never reaches the mode's
  // click-to-activate handler — activating the block would tear the widget down
  // to raw `- [ ]` source before the toggle landed. The checkbox's own state is
  // driven by the source round-trip, not the native click, so we own it fully.
  list.addEventListener('mousedown', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const box = target?.closest<HTMLInputElement>('input.cm-tasklist__box');
    if (box === null || box === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const index = Number(box.dataset.index);
    host.replaceSource(view, list, toggleTaskLine(source, index));
  });

  // Keyboard parity: a focused checkbox toggles on Space/Enter (which fire
  // keydown, not mousedown). preventDefault suppresses the native toggle so the
  // source round-trip stays the single source of truth (no visual desync).
  list.addEventListener('keydown', (event) => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    const target = event.target instanceof Element ? event.target : null;
    const box = target?.closest<HTMLInputElement>('input.cm-tasklist__box');
    if (box === null || box === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const index = Number(box.dataset.index);
    host.replaceSource(view, list, toggleTaskLine(source, index));
  });

  return list;
};

/**
 * The block widget for a GFM task list. `eq` by source keeps the live DOM across
 * rebuilds that don't change the list; `ignoreEvent` keeps CodeMirror's own
 * handling out so the closure above owns the (checkbox) interaction.
 */
export class TaskListWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly host: TaskListWidgetHost,
  ) {
    super();
  }

  override eq(other: TaskListWidget): boolean {
    return other.source === this.source;
  }

  toDOM(view: EditorView): HTMLElement {
    // Re-parse from source (a widget can outlive the deco set that made it); the
    // mode only builds a TaskListWidget for sources that parse, so the empty
    // fallback is unreachable in practice.
    const items = parseTaskList(this.source) ?? [];
    return buildTaskListWidgetDom(view, this.source, items, this.host);
  }

  override ignoreEvent(event: Event): boolean {
    // The checkbox owns its own clicks (the widget's mousedown toggles the
    // source and swallows the event) — keep CM out of those. But a click on the
    // LABEL must flow through to the mode's click-to-activate handler so the
    // block reveals its raw source for text editing (#884); returning `true`
    // unconditionally swallowed label clicks too, so labels were uneditable.
    const target = event.target instanceof Element ? event.target : null;
    return target?.closest('input.cm-tasklist__box') !== null;
  }
}

/**
 * An inline checkbox that replaces the literal `- [ ] ` / `- [x] ` marker prefix
 * of ONE task line in Rich mode (#689). Unlike the block widget above, the rest
 * of the line stays live (the label is real, editable source); only the marker
 * run is rendered as a real checkbox. Toggling flips the bracket state on that
 * line in the document — a precise single-character change at the bracket, so
 * the round-trip is byte-exact and the caret/decorations are undisturbed.
 *
 * `lineFrom` is the document offset of the task line's start; the widget reads
 * the live line text at click time (offsets may have shifted since render) and
 * rewrites only the bracket character, never trusting a stale snapshot.
 */
export class RichTaskCheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly lineFrom: number,
  ) {
    super();
  }

  override eq(other: RichTaskCheckboxWidget): boolean {
    return other.checked === this.checked && other.lineFrom === this.lineFrom;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('span');
    wrap.className = 'cm-rich-task';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-rich-task__box';
    box.checked = this.checked;
    box.setAttribute('aria-label', this.checked ? 'Completed task' : 'Incomplete task');
    // Toggle on mousedown (swallowed) so the press never reaches CodeMirror's
    // caret placement / the reveal-on-caret path; the source rewrite drives the
    // checkbox state on the next render, not the native click.
    const toggle = (): void => {
      const line = view.state.doc.lineAt(this.lineFrom);
      if (!isTaskLine(line.text)) return;
      const next = toggleTaskLine(line.text, 0);
      if (next === line.text) return;
      view.dispatch({ changes: { from: line.from, to: line.to, insert: next } });
    };
    wrap.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggle();
    });
    // Keyboard parity: Space/Enter on the focused checkbox fires keydown, not
    // mousedown; preventDefault keeps the native toggle from desyncing the
    // source-driven state.
    wrap.addEventListener('keydown', (event) => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      event.preventDefault();
      event.stopPropagation();
      toggle();
    });
    wrap.appendChild(box);
    return wrap;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}
