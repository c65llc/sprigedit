import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ModeToggle, loadEntryMode, saveEntryMode } from './mode-toggle';
import { ModeGlyph } from './mode-glyph';

afterEach(() => {
  localStorage.clear();
});

describe('ModeToggle', () => {
  it('renders the TARGET mode glyph — the elided cell of the segmented control', () => {
    // In Visual the lone glyph is Source's markdown mark: the field's rendered
    // content already signals the current mode, so the toggle spends its one
    // glyph advertising the other view (#643's discoverability rule).
    const { container, rerender } = render(<ModeToggle mode="visual" onChange={() => {}} />);
    const glyph = (): Element | null => container.querySelector('.au-modeglyph');
    expect(glyph()?.querySelector('svg')?.getAttribute('data-icon')).toBe('markdown');
    expect(glyph()).toHaveClass('au-modeglyph--source');
    rerender(<ModeToggle mode="source" onChange={() => {}} />);
    expect(glyph()?.querySelector('svg')?.getAttribute('data-icon')).toBe('eye');
    expect(glyph()).toHaveClass('au-modeglyph--rich');
  });

  it('names the target in the aria-label and matching title', () => {
    render(<ModeToggle mode="visual" onChange={() => {}} />);
    const button = screen.getByRole('button', { name: 'Switch to Source view' });
    expect(button).toHaveAttribute('title', 'Switch to Source view');
  });

  it('flips to the target mode on click', () => {
    const onChange = vi.fn();
    const { rerender } = render(<ModeToggle mode="visual" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Source view' }));
    expect(onChange).toHaveBeenLastCalledWith('source');
    rerender(<ModeToggle mode="source" onChange={onChange} />);
    // EntryMode's historical `visual` id means prose, not document Block mode.
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Visual view' }));
    expect(onChange).toHaveBeenLastCalledWith('visual');
  });

  it('is a native button (Space/Enter activation comes for free)', () => {
    render(<ModeToggle mode="visual" onChange={() => {}} />);
    const button = screen.getByRole('button', { name: 'Switch to Source view' });
    expect(button.tagName).toBe('BUTTON');
    expect(button).toHaveAttribute('type', 'button');
  });

  it('walks the density ladder through the size prop', () => {
    const { container, rerender } = render(<ModeToggle mode="visual" onChange={() => {}} />);
    const button = (): Element | null => container.querySelector('.au-modetoggle');
    // M (28px) is the unmodified base class.
    expect(button()?.className).toBe('au-modetoggle');
    rerender(<ModeToggle mode="visual" onChange={() => {}} size="sm" />);
    expect(button()).toHaveClass('au-modetoggle--sm');
    rerender(<ModeToggle mode="visual" onChange={() => {}} size="touch" />);
    expect(button()).toHaveClass('au-modetoggle--touch');
  });

  it('passes through a caller className', () => {
    const { container } = render(<ModeToggle mode="visual" onChange={() => {}} className="composer__mode" />);
    expect(container.querySelector('.au-modetoggle')).toHaveClass('composer__mode');
  });

  it('announces the landed mode through the polite live region', () => {
    const { container, rerender } = render(<ModeToggle mode="visual" onChange={() => {}} />);
    const live = container.querySelector('.au-mode-live');
    expect(live).toHaveAttribute('aria-live', 'polite');
    expect(live).toHaveTextContent('');
    rerender(<ModeToggle mode="source" onChange={() => {}} />);
    expect(live).toHaveTextContent('Source view');
    rerender(<ModeToggle mode="visual" onChange={() => {}} />);
    expect(live).toHaveTextContent('Visual view');
  });
});

describe('ModeGlyph', () => {
  it('is decorative and merges a caller className', () => {
    // `rich` presents as Visual — the eye icon (#688).
    const { container } = render(<ModeGlyph mode="rich" className="menu__glyph" />);
    const glyph = container.querySelector('.au-modeglyph');
    expect(glyph).toHaveAttribute('aria-hidden', 'true');
    expect(glyph).toHaveClass('au-modeglyph--rich');
    expect(glyph).toHaveClass('menu__glyph');
    expect(glyph?.querySelector('svg')?.getAttribute('data-icon')).toBe('eye');
  });
});

describe('loadEntryMode', () => {
  it("defaults to 'visual' when nothing is stored (the suite-wide entry default)", () => {
    expect(loadEntryMode('sosta')).toBe('visual');
  });

  it('reads the per-app persisted value', () => {
    localStorage.setItem('tasks.entryMode', 'source');
    expect(loadEntryMode('tasks')).toBe('source');
    // One value PER APP: another app's key is untouched by tasks'.
    expect(loadEntryMode('sosta')).toBe('visual');
  });

  it('falls back on unknown stored values', () => {
    localStorage.setItem('sosta.entryMode', 'rich'); // not an entry-field mode
    expect(loadEntryMode('sosta')).toBe('visual');
  });

  it('honours an explicit fallback', () => {
    expect(loadEntryMode('edit', 'source')).toBe('source');
  });
});

describe('saveEntryMode (#890)', () => {
  it('persists the per-app default that loadEntryMode then reads', () => {
    saveEntryMode('sosta', 'source');
    expect(loadEntryMode('sosta')).toBe('source');
    // One value PER APP — another app is untouched.
    expect(loadEntryMode('tasks')).toBe('visual');
    saveEntryMode('sosta', 'visual');
    expect(loadEntryMode('sosta')).toBe('visual');
  });
});
