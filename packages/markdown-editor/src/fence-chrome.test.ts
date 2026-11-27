// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { languageLabel, mountFenceControls, type FenceChromeHost } from './fence-chrome';

const press = (el: Element): void => {
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
};

const setup = (info: string) => {
  document.body.innerHTML = '';
  const root = document.createElement('figure');
  const head = document.createElement('div');
  head.className = 'au-md-fence__head';
  root.appendChild(head);
  document.body.appendChild(root);
  const host: FenceChromeHost = { setLanguage: vi.fn(), deleteBlock: vi.fn() };
  mountFenceControls(head, root, info, host);
  const pick = head.querySelector<HTMLButtonElement>('.au-md-fence__pick');
  return { root, head, host, pick: pick as HTMLButtonElement };
};

const openMenu = (pick: HTMLButtonElement): HTMLElement => {
  press(pick);
  return document.querySelector('.au-md-fence__menu') as HTMLElement;
};

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('languageLabel', () => {
  it('names the block, including when it has no language', () => {
    expect(languageLabel('')).toBe('Plain text');
    expect(languageLabel('ts')).toBe('TypeScript');
    expect(languageLabel('  RUST ')).toBe('Rust');
  });

  it('keeps the author’s own word for a language we do not offer', () => {
    // Edit is a lens over a file it did not write. Showing "Plain text" for a
    // ```diff block would be reporting something untrue about the document.
    expect(languageLabel('diff')).toBe('diff');
  });
});

describe('mountFenceControls', () => {
  it('adds a language picker and a delete control', () => {
    const { head } = setup('ts');
    expect(head.querySelector('.au-md-fence__pick')?.textContent).toContain('TypeScript');
    expect(head.querySelector('.au-md-fence__delete')).not.toBeNull();
  });

  it('opens the picker with the current language checked', () => {
    const { pick } = setup('rust');
    const menu = openMenu(pick);
    const checked = menu.querySelectorAll('[aria-checked="true"]');
    expect(checked).toHaveLength(1);
    expect(checked[0]?.textContent).toBe('Rust');
    expect(pick.getAttribute('aria-expanded')).toBe('true');
  });

  it('reports the language through the host, by markdown token not display name', () => {
    const { pick, host, root } = setup('');
    const menu = openMenu(pick);
    const item = [...menu.querySelectorAll('button')].find((b) => b.textContent === 'TypeScript');
    item?.click();
    expect(host.setLanguage).toHaveBeenCalledWith(root, 'ts');
  });

  it('clears the language when Plain text is chosen', () => {
    const { pick, host, root } = setup('ts');
    const menu = openMenu(pick);
    const item = [...menu.querySelectorAll('button')].find((b) => b.textContent === 'Plain text');
    item?.click();
    expect(host.setLanguage).toHaveBeenCalledWith(root, '');
  });

  it('seeds the free-text field with an info string it does not offer', () => {
    // The author's word is the starting point for editing it — not something
    // they have to retype from memory into an empty box.
    const { pick } = setup('objective-c++');
    const menu = openMenu(pick);
    const field = menu.querySelector<HTMLInputElement>('.au-md-fence__menu-field');
    expect(field?.value).toBe('objective-c++');
  });

  it('leaves the free-text field empty when the language IS offered', () => {
    const { pick } = setup('ts');
    const menu = openMenu(pick);
    expect(menu.querySelector<HTMLInputElement>('.au-md-fence__menu-field')?.value).toBe('');
  });

  it('commits a free-text language on Enter', () => {
    const { pick, host, root } = setup('');
    const menu = openMenu(pick);
    const field = menu.querySelector<HTMLInputElement>('.au-md-fence__menu-field') as HTMLInputElement;
    field.value = 'nginx';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(host.setLanguage).toHaveBeenCalledWith(root, 'nginx');
  });

  it('deletes the block through the host', () => {
    const { head, host, root } = setup('ts');
    press(head.querySelector('.au-md-fence__delete') as Element);
    expect(host.deleteBlock).toHaveBeenCalledWith(root);
  });

  it('swallows the press so it never reaches the editor underneath', () => {
    // On the ACTIVE fence this chrome sits over live source: letting the press
    // through would move the caret, re-project the block, and tear the menu
    // down in the same frame.
    const { pick } = setup('ts');
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    pick.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('renders the menu on the body, escaping the fence’s clipped overflow', () => {
    const { pick } = setup('ts');
    const menu = openMenu(pick);
    expect(menu.parentElement).toBe(document.body);
    expect(menu.style.position).toBe('');
    // The stylesheet owns `position: fixed`; JS owns only where.
    expect(menu.style.left).not.toBe('');
  });

  it('closes on a press outside', async () => {
    const { pick } = setup('ts');
    openMenu(pick);
    // The outside-press listener is armed on the next macrotask, so the press
    // that OPENED the menu can't also close it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    press(document.body);
    expect(document.querySelector('.au-md-fence__menu')).toBeNull();
    expect(pick.getAttribute('aria-expanded')).toBe('false');
  });

  it('does not close on the very press that opened it', async () => {
    const { pick } = setup('ts');
    openMenu(pick);
    expect(document.querySelector('.au-md-fence__menu')).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector('.au-md-fence__menu')).not.toBeNull();
  });

  it('closes when the page scrolls under it', () => {
    // The menu is `fixed`, so it cannot follow a scroller. Closing is honest;
    // leaving it floating over unrelated content is not.
    const { pick } = setup('ts');
    openMenu(pick);
    document.dispatchEvent(new Event('scroll'));
    expect(document.querySelector('.au-md-fence__menu')).toBeNull();
  });

  it('keeps only one picker open across two blocks', () => {
    const first = setup('ts');
    const second = setup('rust');
    openMenu(first.pick);
    openMenu(second.pick);
    expect(document.querySelectorAll('.au-md-fence__menu')).toHaveLength(1);
    expect(first.pick.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes on Escape', () => {
    const { pick } = setup('ts');
    const menu = openMenu(pick);
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(document.querySelector('.au-md-fence__menu')).toBeNull();
  });

  it('toggles shut on a second press, by pointer and by key', () => {
    const { pick } = setup('ts');
    press(pick);
    press(pick);
    expect(document.querySelector('.au-md-fence__menu')).toBeNull();
    pick.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(document.querySelector('.au-md-fence__menu')).not.toBeNull();
    pick.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(document.querySelector('.au-md-fence__menu')).toBeNull();
  });

  it('ignores keys that are not Enter or Space', () => {
    const { head, host, pick } = setup('ts');
    pick.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(document.querySelector('.au-md-fence__menu')).toBeNull();
    const del = head.querySelector('.au-md-fence__delete') as Element;
    del.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(host.deleteBlock).not.toHaveBeenCalled();
  });

  it('leaves the menu open when a key inside it is not Escape', () => {
    const { pick } = setup('ts');
    const menu = openMenu(pick);
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.querySelector('.au-md-fence__menu')).not.toBeNull();
  });

  it('leaves the free-text field alone on a key that is not Enter', () => {
    const { pick, host } = setup('ts');
    const menu = openMenu(pick);
    const field = menu.querySelector<HTMLInputElement>('.au-md-fence__menu-field') as HTMLInputElement;
    field.value = 'half-typ';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
    expect(host.setLanguage).not.toHaveBeenCalled();
  });

  it('ignores a press INSIDE the menu — that is how you use it', () => {
    const { pick } = setup('ts');
    const menu = openMenu(pick);
    press(menu);
    expect(document.querySelector('.au-md-fence__menu')).not.toBeNull();
  });

  it('drives both controls from the keyboard', () => {
    const { head, host, root, pick } = setup('ts');
    pick.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(document.querySelector('.au-md-fence__menu')).not.toBeNull();
    const del = head.querySelector('.au-md-fence__delete') as Element;
    del.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(host.deleteBlock).toHaveBeenCalledWith(root);
    // Deleting the block takes any open picker with it.
    expect(document.querySelector('.au-md-fence__menu')).toBeNull();
  });
});
