// The Document inspector (design 014 · 1) — the rail pane that edits a file's
// frontmatter as typed fields.
//
// The rule the whole pane is built around: it writes ONE value span at a time,
// and never re-serialises anything it did not touch. A YAML tool that
// round-trips the block would reformat keys the author never opened, which is
// exactly the kind of unasked-for rewrite ADR 0014 forbids. So these tests care
// most about what is NOT written.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DocumentInspector, type InspectorEntry, type DocumentInspectorProps } from './document-inspector';

const entry = (over: Partial<InspectorEntry> & Pick<InspectorEntry, 'key' | 'kind'>): InspectorEntry => ({
  valueStart: 0,
  valueEnd: 10,
  value: '',
  items: [],
  ...over,
});

const mount = (entries: InspectorEntry[] | null, over: Partial<DocumentInspectorProps> = {}) => {
  const props: DocumentInspectorProps = {
    entries,
    onSetValue: vi.fn(),
    onAddFrontmatter: vi.fn(),
    onAddKey: vi.fn(),
    onRemoveFrontmatter: vi.fn(),
    onEditInSource: vi.fn(),
    ...over,
  };
  render(<DocumentInspector {...props} />);
  return props;
};

describe('DocumentInspector — no frontmatter', () => {
  it('says so plainly and offers the one action', () => {
    // The design's answer to "always visible lies · never visible hides": the
    // reading column shows nothing, and the rail — whose job IS describing the
    // document — says there is nothing to describe.
    const p = mount(null);
    expect(screen.getByText(/prose all the way down/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Add/ }));
    expect(p.onAddFrontmatter).toHaveBeenCalledWith('title');
  });
});

describe('DocumentInspector — one row per kind', () => {
  it('a boolean is a switch that writes the word, not a checkbox state', () => {
    const p = mount([entry({ key: 'draft', kind: 'boolean', value: 'false' })]);
    const box = screen.getByRole('checkbox');
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(p.onSetValue).toHaveBeenCalledWith(0, 10, 'true');
  });

  it('a checked boolean writes `false` on the way back', () => {
    const p = mount([entry({ key: 'draft', kind: 'boolean', value: 'true' })]);
    expect(screen.getByRole('checkbox')).toBeChecked();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(p.onSetValue).toHaveBeenCalledWith(0, 10, 'false');
  });

  it('a date gets a date control', () => {
    const p = mount([entry({ key: 'due', kind: 'date', value: '2026-08-06' })]);
    const field = screen.getByLabelText('due');
    expect(field).toHaveValue('2026-08-06');
    fireEvent.change(field, { target: { value: '2026-09-01' } });
    expect(p.onSetValue).toHaveBeenCalledWith(0, 10, '2026-09-01');
  });

  it('text commits on blur, and writes NOTHING when it comes back unchanged', () => {
    const p = mount([entry({ key: 'title', kind: 'text', value: 'Terns' })]);
    const field = screen.getByLabelText('title');
    fireEvent.blur(field);
    expect(p.onSetValue).not.toHaveBeenCalled(); // ADR 0014 exact-preservation

    fireEvent.change(field, { target: { value: 'Tern counts' } });
    fireEvent.blur(field);
    expect(p.onSetValue).toHaveBeenCalledWith(0, 10, 'Tern counts');
  });

  it('an empty key reads as empty rather than as missing', () => {
    mount([entry({ key: 'subtitle', kind: 'null', value: '' })]);
    expect(screen.getByLabelText('subtitle')).toHaveAttribute('placeholder', 'empty');
  });

  it('a sequence is chips, and adding one keeps every item the author wrote', () => {
    const p = mount([entry({ key: 'tags', kind: 'sequence', value: '[a, b]', items: ['a', 'b'] })]);
    expect(screen.getByRole('button', { name: 'a' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'b' })).toBeInTheDocument();
    const add = screen.getByLabelText('Add to tags');
    fireEvent.change(add, { target: { value: 'c' } });
    fireEvent.keyDown(add, { key: 'Enter' });
    expect(p.onSetValue).toHaveBeenCalledWith(0, 10, '[a, b, c]');
  });

  it('a blank chip is not worth writing', () => {
    const p = mount([entry({ key: 'tags', kind: 'sequence', value: '[a]', items: ['a'] })]);
    const add = screen.getByLabelText('Add to tags');
    fireEvent.change(add, { target: { value: '   ' } });
    fireEvent.keyDown(add, { key: 'Enter' });
    expect(p.onSetValue).not.toHaveBeenCalled();
  });

  it('removing a chip rewrites the sequence without it', () => {
    const p = mount([entry({ key: 'tags', kind: 'sequence', value: '[a, b]', items: ['a', 'b'] })]);
    fireEvent.click(screen.getByRole('button', { name: 'a' }));
    expect(p.onSetValue).toHaveBeenCalledWith(0, 10, '[b]');
  });

  it('an opaque value is SHOWN, not hidden, with an honest exit to Source', () => {
    // A document you cannot fully see in the inspector is worse than one field
    // you have to edit as text.
    const p = mount([entry({ key: 'author', kind: 'opaque', value: '\n  name: A\n  email: b@c', valueStart: 42 })]);
    expect(screen.getByText(/name: A/)).toBeInTheDocument();
    expect(screen.getByText('mapping')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Edit in Source/ }));
    expect(p.onEditInSource).toHaveBeenCalledWith(42);
    // And no control that could re-serialise it.
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('an opaque value with nothing on the line still shows a mark', () => {
    mount([entry({ key: 'author', kind: 'opaque', value: '   ' })]);
    expect(screen.getByText('…')).toBeInTheDocument();
  });
});

describe('DocumentInspector — adding and removing keys', () => {
  it('writes nothing when the new key is committed unnamed', () => {
    const p = mount([entry({ key: 'title', kind: 'text', value: 'Terns' })]);
    fireEvent.click(screen.getByRole('button', { name: '+ Add key' }));
    fireEvent.keyDown(screen.getByLabelText('Name this key'), { key: 'Enter' });
    expect(p.onAddKey).not.toHaveBeenCalled();
    // …and the row is gone rather than left hanging empty.
    expect(screen.queryByLabelText('Name this key')).toBeNull();
  });

  it('writes the key once it has a name', () => {
    const p = mount([entry({ key: 'title', kind: 'text', value: 'Terns' })]);
    fireEvent.click(screen.getByRole('button', { name: '+ Add key' }));
    const field = screen.getByLabelText('Name this key');
    fireEvent.change(field, { target: { value: 'math' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(p.onAddKey).toHaveBeenCalledWith('math');
  });

  it('Escape abandons the new key without writing it', () => {
    const p = mount([entry({ key: 'title', kind: 'text', value: 'Terns' })]);
    fireEvent.click(screen.getByRole('button', { name: '+ Add key' }));
    const field = screen.getByLabelText('Name this key');
    fireEvent.change(field, { target: { value: 'oops' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(p.onAddKey).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Name this key')).toBeNull();
  });

  it('blurring the name field commits it, so a click elsewhere is not a loss', () => {
    const p = mount([entry({ key: 'title', kind: 'text', value: 'Terns' })]);
    fireEvent.click(screen.getByRole('button', { name: '+ Add key' }));
    const field = screen.getByLabelText('Name this key');
    fireEvent.change(field, { target: { value: 'math' } });
    fireEvent.blur(field);
    expect(p.onAddKey).toHaveBeenCalledWith('math');
  });

  it('Remove takes the whole block, fences included', () => {
    const p = mount([entry({ key: 'title', kind: 'text', value: 'Terns' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove all keys' }));
    expect(p.onRemoveFrontmatter).toHaveBeenCalledTimes(1);
  });

  // ── The Inspector's stated box (027 · slice 3 · 4) ─────────────────────────

  it('gives the pane exactly one action, in the foot', () => {
    mount([entry({ key: 'title', kind: 'text', value: 'Terns' })]);
    const foot = document.querySelector('.au-inspector__foot');
    expect(foot).not.toBeNull();
    // One command, and it is `+ Add key`. `Remove all keys` still exists — it
    // sits with the rows it removes, which is what let the foot hold one thing.
    const commands = [...(foot?.querySelectorAll('button') ?? [])];
    expect(commands.length).toBe(1);
    expect(commands[0]?.textContent).toBe('+ Add key');
    expect(screen.getByRole('button', { name: 'Remove all keys' })).toBeInTheDocument();
  });

  it('offers a pencil on an editable value, and hides it from the reader', () => {
    mount([entry({ key: 'title', kind: 'text', value: 'Terns' })]);
    const pencil = document.querySelector('.au-inspector__pencil');
    expect(pencil).not.toBeNull();
    // Decoration, not the affordance: the input is already named, and the
    // RESTING cue is the dashed baseline, which touch can see and this cannot.
    expect(pencil?.getAttribute('aria-hidden')).toBe('true');
    expect(pencil?.querySelector('svg')?.getAttribute('data-icon')).toBe('pencil');
  });

  it('leaves the Source exit on the value\u2019s own row, never in the foot', () => {
    // "It is an exit from a value, not a mode of the pane" — so it must never
    // drift into the foot, which now holds exactly one command.
    mount([entry({ key: 'refs', kind: 'opaque', value: '- a\n- b' })]);
    const source = document.querySelector('.au-inspector__source');
    expect(source).not.toBeNull();
    expect(source?.closest('.au-inspector__row')).not.toBeNull();
    expect(source?.closest('.au-inspector__foot')).toBeNull();
  });
});
