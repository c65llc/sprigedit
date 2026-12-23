import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ModeSwitcher } from './mode-switcher';
import type { EditorMode } from '@sprigedit/markdown-editor';

// jsdom reports a non-mac platform, so shortcut hints render as Ctrl+N.

// `modes` is required since #2435 — the switcher no longer guesses. These are
// the two shapes a host can offer: the shipped pair, and the development pair
// where Block has taken Visual's slot. ALL exists only for the presentational
// tests below, which exercise glyphs and roving focus rather than the mode
// contract, and want one of every segment on screen at once.
const ALL: readonly EditorMode[] = ['rich', 'visual', 'source'];
const SHIPPED: readonly EditorMode[] = ['rich', 'source'];
const WITH_BLOCK: readonly EditorMode[] = ['visual', 'source'];

describe('ModeSwitcher', () => {
  it('renders a labelled radiogroup with one radio per mode', () => {
    render(<ModeSwitcher mode="source" onChange={() => {}} modes={ALL} />);
    const group = screen.getByRole('radiogroup', { name: 'View mode' });
    expect(group).toBeInTheDocument();
    const radios = screen.getAllByRole('radio');
    // #688: fixed Visual · Block · Source order.
    expect(radios.map((r) => r.getAttribute('aria-label'))).toEqual(['Visual', 'Block', 'Source']);
  });

  it('checks exactly the current mode', () => {
    render(<ModeSwitcher mode="visual" onChange={() => {}} modes={ALL} />);
    expect(screen.getByRole('radio', { name: 'Visual' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: 'Block' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Source' })).toHaveAttribute('aria-checked', 'false');
  });

  it('gives each segment its mode glyph (#688: Visual eye, Block ¶, Source markdown)', () => {
    render(<ModeSwitcher mode="visual" onChange={() => {}} modes={ALL} />);
    const glyphOf = (name: string): HTMLElement => {
      const glyph = screen.getByRole('radio', { name }).querySelector('.au-modeglyph');
      if (!(glyph instanceof HTMLElement)) throw new Error(`no glyph in ${name}`);
      return glyph;
    };
    // Visual = the eye icon (full WYSIWYG); class carries the internal id `rich`.
    expect(glyphOf('Visual').querySelector('svg')?.getAttribute('data-icon')).toBe('eye');
    expect(glyphOf('Visual')).toHaveClass('au-modeglyph--rich');
    // Block = the `blocks` icon (#883 — was the ¶ alinea); internal id `visual`.
    expect(glyphOf('Block').querySelector('svg')?.getAttribute('data-icon')).toBe('blocks');
    expect(glyphOf('Block')).toHaveClass('au-modeglyph--visual');
    // Source = the markdown mark icon.
    expect(glyphOf('Source').querySelector('svg')?.getAttribute('data-icon')).toBe('markdown');
    expect(glyphOf('Source')).toHaveClass('au-modeglyph--source');
    expect(glyphOf('Visual')).toHaveAttribute('aria-hidden', 'true');
  });

  it('renders the mono mode labels, hidden by the icononly modifier (#643)', () => {
    const { container, rerender } = render(<ModeSwitcher mode="source" onChange={() => {}} modes={ALL} />);
    const root = container.querySelector('.au-modeseg');
    expect(root).not.toBeNull();
    expect(root).not.toHaveClass('au-modeseg--icononly');
    // Labels render in every variant (icononly hides them in CSS only, so the
    // accessible structure is identical in both).
    expect(container.querySelectorAll('.au-modeseg__label')).toHaveLength(3);
    rerender(<ModeSwitcher mode="source" onChange={() => {}} iconOnly modes={ALL} />);
    expect(container.querySelector('.au-modeseg')).toHaveClass('au-modeseg--icononly');
    expect(container.querySelectorAll('.au-modeseg__label')).toHaveLength(3);
  });

  it('is one tab stop: only the checked segment is tabbable (roving tabindex)', () => {
    render(<ModeSwitcher mode="rich" onChange={() => {}} modes={ALL} />);
    expect(screen.getByRole('radio', { name: 'Visual' })).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('radio', { name: 'Block' })).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('radio', { name: 'Source' })).toHaveAttribute('tabindex', '-1');
  });

  it('titles each segment with the full name + platform shortcut (#688 order)', () => {
    render(<ModeSwitcher mode="source" onChange={() => {}} modes={SHIPPED} />);
    expect(screen.getByRole('radio', { name: 'Visual' })).toHaveAttribute('title', 'Visual Ctrl+1');
    expect(screen.getByRole('radio', { name: 'Source' })).toHaveAttribute('title', 'Source Ctrl+3');
  });

  // #2435: the hint is derived from what is OFFERED, not from a fixed table.
  // Block inherits Visual's slot, so it inherits Visual's key — and Source does
  // not slide down to Ctrl+2 to fill the gap, because a digit shortcut is
  // muscle memory and Ctrl+2 is nobody's.
  it("gives Block Visual's key when Block holds the slot, and leaves Ctrl+2 unclaimed", () => {
    render(<ModeSwitcher mode="source" onChange={() => {}} modes={WITH_BLOCK} />);
    expect(screen.getByRole('radio', { name: 'Block' })).toHaveAttribute('title', 'Block Ctrl+1');
    expect(screen.getByRole('radio', { name: 'Source' })).toHaveAttribute('title', 'Source Ctrl+3');
    expect(screen.queryByRole('radio', { name: 'Visual' })).toBeNull();
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio.getAttribute('title')).not.toContain('Ctrl+2');
    }
  });

  it('clicking a segment selects its mode', () => {
    const onChange = vi.fn();
    render(<ModeSwitcher mode="source" onChange={onChange} modes={ALL} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Visual' }));
    expect(onChange).toHaveBeenCalledWith('rich');
  });

  it('announces the landed mode through the polite live region (#643)', () => {
    const { container, rerender } = render(<ModeSwitcher mode="source" onChange={() => {}} modes={ALL} />);
    const live = container.querySelector('.au-mode-live');
    expect(live).not.toBeNull();
    expect(live).toHaveAttribute('aria-live', 'polite');
    // Quiet on mount — the announcement narrates switches, not the status quo.
    expect(live).toHaveTextContent('');
    rerender(<ModeSwitcher mode="visual" onChange={() => {}} modes={ALL} />);
    expect(live).toHaveTextContent('Block view');
  });

  it('ArrowRight / ArrowDown select the next mode and move focus', () => {
    // Order is Visual · Block · Source; start on Visual (the first cell).
    const onChange = vi.fn();
    render(<ModeSwitcher mode="rich" onChange={onChange} modes={ALL} />);
    const visual = screen.getByRole('radio', { name: 'Visual' });
    visual.focus();
    fireEvent.keyDown(visual, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('visual'); // Block
    expect(screen.getByRole('radio', { name: 'Block' })).toHaveFocus();

    fireEvent.keyDown(visual, { key: 'ArrowDown' });
    expect(onChange).toHaveBeenLastCalledWith('visual'); // still from mode="rich" (controlled)
  });

  it('ArrowLeft / ArrowUp select the previous mode, wrapping at the start', () => {
    const onChange = vi.fn();
    render(<ModeSwitcher mode="rich" onChange={onChange} modes={ALL} />);
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Visual' }), { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith('source'); // wrapped to the end
    expect(screen.getByRole('radio', { name: 'Source' })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole('radio', { name: 'Visual' }), { key: 'ArrowUp' });
    expect(onChange).toHaveBeenLastCalledWith('source');
  });

  it('ArrowRight wraps from the last mode back to the first', () => {
    const onChange = vi.fn();
    render(<ModeSwitcher mode="source" onChange={onChange} modes={ALL} />);
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Source' }), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('rich'); // wrap to Visual
  });

  it('ignores keys outside the radio-group arrows', () => {
    const onChange = vi.fn();
    render(<ModeSwitcher mode="source" onChange={onChange} modes={ALL} />);
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Source' }), { key: 'Enter' });
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Source' }), { key: 'a' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('passes through a caller className alongside the base class', () => {
    const { container } = render(<ModeSwitcher mode="source" onChange={() => {}} className="bar__mode" modes={ALL} />);
    const root = container.querySelector('.au-modeseg');
    expect(root).toHaveClass('bar__mode');
  });

  // ---- #690: narrowed mode set + label style ----------------------------

  it('renders only the enabled modes, in the fixed Visual · Block · Source order', () => {
    // Pass them out of order to prove the switcher imposes the fixed order.
    render(<ModeSwitcher mode="rich" onChange={() => {}} modes={['source', 'rich']} />);
    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => r.getAttribute('aria-label'))).toEqual(['Visual', 'Source']);
  });

  it('arrow keys move over the enabled segments only (the disabled one is skipped)', () => {
    const onChange = vi.fn();
    // Block is disabled, so ArrowRight from Visual lands on Source, not Block.
    const { rerender } = render(<ModeSwitcher mode="rich" onChange={onChange} modes={['rich', 'source']} />);
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Visual' }), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('source');
    // From the last enabled segment, ArrowRight wraps back to the first.
    rerender(<ModeSwitcher mode="source" onChange={onChange} modes={['rich', 'source']} />);
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Source' }), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('rich');
  });

  it("labelStyle='word' shows the word label only (no glyph)", () => {
    const { container } = render(<ModeSwitcher mode="source" onChange={() => {}} labelStyle="word" modes={ALL} />);
    expect(container.querySelectorAll('.au-modeseg__label')).toHaveLength(3);
    expect(container.querySelectorAll('.au-modeglyph')).toHaveLength(0);
    // The word variant is not the CSS icononly variant.
    expect(container.querySelector('.au-modeseg')).not.toHaveClass('au-modeseg--icononly');
  });

  it("labelStyle='glyph' shows the glyph only (label hidden by icononly)", () => {
    const { container } = render(<ModeSwitcher mode="source" onChange={() => {}} labelStyle="glyph" modes={ALL} />);
    expect(container.querySelectorAll('.au-modeglyph')).toHaveLength(3);
    expect(container.querySelectorAll('.au-modeseg__label')).toHaveLength(0);
    expect(container.querySelector('.au-modeseg')).toHaveClass('au-modeseg--icononly');
  });
});

describe('ModeSwitcher representation pair', () => {
  it('exposes independent pressed states with keyboard focus and activation', () => {
    const onChange = vi.fn();
    render(<ModeSwitcher mode="source" selectedModes={SHIPPED} modes={SHIPPED} onChange={onChange} />);
    const visual = screen.getByRole('button', { name: 'Visual' });
    const source = screen.getByRole('button', { name: 'Source' });
    expect(visual).toHaveAttribute('aria-pressed', 'true');
    expect(source).toHaveAttribute('aria-pressed', 'true');
    visual.focus();
    fireEvent.keyDown(visual, { key: 'ArrowRight' });
    expect(source).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(source);
    expect(onChange).toHaveBeenCalledWith('source');
  });
});
