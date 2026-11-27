// Direct unit coverage for the task-list widgets (#689): the block widget's
// empty-label branch + the rich inline checkbox's eq/ignoreEvent and stale-line
// guard, beyond the live-editor round-trips in visual-mode-task / rich-mode.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { TaskListWidget, RichTaskCheckboxWidget, type TaskListWidgetHost } from './task-list-widget';

let view: EditorView;

const mountView = (doc: string): EditorView => {
  view = new EditorView({ state: EditorState.create({ doc }), parent: document.body });
  return view;
};

afterEach(() => {
  view?.destroy();
  document.body.innerHTML = '';
});

describe('TaskListWidget DOM', () => {
  const host: TaskListWidgetHost = {
    renderLabel: (t) => (t === '' ? '' : `<em>${t}</em>`),
    replaceSource: () => undefined,
  };

  it('renders a checkbox + rendered label per item; an empty label is a nbsp placeholder', () => {
    mountView('x');
    const dom = new TaskListWidget('- [ ] a\n- [x] ', host).toDOM(view);
    const boxes = dom.querySelectorAll<HTMLInputElement>('input.cm-tasklist__box');
    expect(boxes.length).toBe(2);
    expect(boxes[1]?.checked).toBe(true);
    const labels = dom.querySelectorAll('.cm-tasklist__label');
    expect(labels[0]?.innerHTML).toBe('<em>a</em>');
    expect(labels[1]?.textContent).toBe(' '); // empty label → nbsp keeps the row clickable
  });

  it('eq compares by source', () => {
    expect(new TaskListWidget('- [ ] a', host).eq(new TaskListWidget('- [ ] a', host))).toBe(true);
  });

  // #884: ignoreEvent is selective — the checkbox owns its own clicks (CM stays
  // out so the source round-trip drives its state), but a click on the LABEL
  // must reach the mode's click-to-activate handler so the block reveals source.
  it('ignoreEvent is true only for the checkbox, false for the label', () => {
    const w = new TaskListWidget('- [ ] a', host);
    // Dispatch on real nodes so `event.target` (read-only) is set naturally.
    const box = document.createElement('input');
    box.className = 'cm-tasklist__box';
    const label = document.createElement('span');
    label.className = 'cm-tasklist__label';
    document.body.append(box, label);
    const ignoredFor = (el: Element): boolean => {
      let result = false;
      el.addEventListener('mousedown', (ev) => {
        result = w.ignoreEvent(ev);
      });
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      return result;
    };
    expect(ignoredFor(box)).toBe(true);
    expect(ignoredFor(label)).toBe(false);
  });
});

describe('RichTaskCheckboxWidget', () => {
  it('eq compares by checked state AND line offset', () => {
    expect(new RichTaskCheckboxWidget(true, 0).eq(new RichTaskCheckboxWidget(true, 0))).toBe(true);
    expect(new RichTaskCheckboxWidget(true, 0).eq(new RichTaskCheckboxWidget(false, 0))).toBe(false);
    expect(new RichTaskCheckboxWidget(true, 0).eq(new RichTaskCheckboxWidget(true, 5))).toBe(false);
    expect(new RichTaskCheckboxWidget(true, 0).ignoreEvent()).toBe(true);
  });

  it('toggles the live task line on click', () => {
    mountView('- [ ] go');
    const dom = new RichTaskCheckboxWidget(false, 0).toDOM(view);
    dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(view.state.doc.toString()).toBe('- [x] go');
  });

  it('is inert when its line is no longer a task line (stale offset guard)', () => {
    mountView('plain text now');
    const dom = new RichTaskCheckboxWidget(false, 0).toDOM(view);
    dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(view.state.doc.toString()).toBe('plain text now');
  });
});

// Keyboard parity: a focused checkbox toggles on Space/Enter (keydown, not
// mousedown), through the same source round-trip, and nothing else does.
const key = (el: Element, k: string): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  return event;
};

describe('TaskListWidget keyboard', () => {
  const setup = () => {
    mountView('x');
    const replaceSource = vi.fn();
    const dom = new TaskListWidget('- [ ] a\n- [x] b', { renderLabel: (t) => t, replaceSource }).toDOM(view);
    document.body.append(dom);
    const boxes = dom.querySelectorAll<HTMLInputElement>('input.cm-tasklist__box');
    return { dom, boxes, replaceSource };
  };

  it.each([' ', 'Enter'])('%j on a box toggles that item, swallowing the native toggle', (k) => {
    const { dom, boxes, replaceSource } = setup();
    const event = key(boxes[1]!, k);
    expect(event.defaultPrevented).toBe(true);
    expect(replaceSource).toHaveBeenCalledWith(view, dom, '- [ ] a\n- [ ] b');
  });

  it('other keys, and keys outside a box, do nothing', () => {
    const { dom, boxes, replaceSource } = setup();
    expect(key(boxes[0]!, 'a').defaultPrevented).toBe(false);
    expect(key(dom.querySelector('.cm-tasklist__label')!, 'Enter').defaultPrevented).toBe(false);
    expect(replaceSource).not.toHaveBeenCalled();
  });

  it('a mousedown outside a box does nothing', () => {
    const { dom, replaceSource } = setup();
    dom.querySelector('.cm-tasklist__label')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(replaceSource).not.toHaveBeenCalled();
  });
});

describe('RichTaskCheckboxWidget keyboard', () => {
  it.each([' ', 'Enter'])('%j toggles the live task line', (k) => {
    mountView('- [x] go');
    const dom = new RichTaskCheckboxWidget(true, 0).toDOM(view);
    expect(key(dom, k).defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe('- [ ] go');
  });

  it('other keys leave the line alone', () => {
    mountView('- [ ] go');
    const dom = new RichTaskCheckboxWidget(false, 0).toDOM(view);
    expect(key(dom, 'x').defaultPrevented).toBe(false);
    expect(view.state.doc.toString()).toBe('- [ ] go');
  });
});
