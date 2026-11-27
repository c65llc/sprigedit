import { describe, it, expect, vi, beforeEach } from 'vitest';
import { decorateImages, IMG_RELINK_EVENT, type ImgRelinkDetail } from './image-fallback';
import { configureAssetImageWorkspace } from './asset-src';

/** Build a rendered-markdown shape containing one image. */
const rootWith = (attrs: {
  src?: string;
  alt?: string;
  title?: string;
}): { root: HTMLElement; img: HTMLImageElement } => {
  const root = document.createElement('div');
  const p = document.createElement('p');
  const img = document.createElement('img');
  if (attrs.src !== undefined) img.setAttribute('src', attrs.src);
  if (attrs.alt !== undefined) img.setAttribute('alt', attrs.alt);
  if (attrs.title !== undefined) img.setAttribute('title', attrs.title);
  p.appendChild(img);
  root.appendChild(p);
  return { root, img };
};

describe('decorateImages (#573)', () => {
  beforeEach(() => configureAssetImageWorkspace('default'));

  it('surfaces alt text as the tooltip and turns loading lazy', () => {
    const { root, img } = rootWith({ src: 'pic.png', alt: 'A pelican' });
    decorateImages(root);
    expect(img.title).toBe('A pelican');
    expect(img.loading).toBe('lazy');
  });

  it('keeps an author-supplied title', () => {
    const { root, img } = rootWith({ src: 'pic.png', alt: 'alt text', title: 'explicit' });
    decorateImages(root);
    expect(img.title).toBe('explicit');
  });

  it('replaces a failed image with the designed broken chip (name over path + re-link)', () => {
    const { root, img } = rootWith({ src: '.assets/9f31c2ae.png', alt: 'freeze-flow' });
    decorateImages(root);
    img.dispatchEvent(new Event('error'));
    expect(root.querySelector('img')).toBeNull();
    const fallback = root.querySelector('.au-md-img-fallback');
    // role=group (not img): the chip carries a focusable re-link action.
    expect(fallback?.getAttribute('role')).toBe('group');
    expect(fallback?.getAttribute('aria-label')).toBe('Image unavailable: freeze-flow');
    expect(fallback?.querySelector('.au-md-img-fallback__name')?.textContent).toBe('freeze-flow');
    expect(fallback?.querySelector('.au-md-img-fallback__path')?.textContent).toBe('.assets/9f31c2ae.png — missing');
    // The single word action — no icon button, no --danger styling hooks.
    expect(fallback?.querySelector('button.au-md-img-fallback__relink')?.textContent).toBe('re-link');
    // The glyph is decorative.
    expect(fallback?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('re-link dispatches a bubbling au-img-relink event carrying src + alt', () => {
    const { root, img } = rootWith({ src: '.assets/9f31c2ae.png', alt: 'freeze-flow' });
    decorateImages(root);
    img.dispatchEvent(new Event('error'));
    const seen = vi.fn();
    root.addEventListener(IMG_RELINK_EVENT, (e) => {
      seen((e as CustomEvent<ImgRelinkDetail>).detail);
    });
    (root.querySelector('.au-md-img-fallback__relink') as HTMLButtonElement).click();
    expect(seen).toHaveBeenCalledWith({ src: '.assets/9f31c2ae.png', alt: 'freeze-flow' });
  });

  it('labels the placeholder with the src file name when there is no alt text', () => {
    const { root, img } = rootWith({ src: 'shots/missing.png' });
    decorateImages(root);
    img.dispatchEvent(new Event('error'));
    const fallback = root.querySelector('.au-md-img-fallback');
    expect(fallback?.getAttribute('aria-label')).toBe('Image unavailable: missing.png');
    expect(fallback?.querySelector('.au-md-img-fallback__path')?.textContent).toBe('shots/missing.png — missing');
  });

  it('handles a src-less, alt-less image: bare "missing" path, no crash', () => {
    const { root, img } = rootWith({});
    decorateImages(root);
    img.dispatchEvent(new Event('error'));
    const fallback = root.querySelector('.au-md-img-fallback');
    expect(fallback).not.toBeNull();
    expect(fallback?.querySelector('.au-md-img-fallback__path')?.textContent).toBe('missing');
    expect(fallback?.getAttribute('aria-label')).toBe('Image unavailable: ');
  });

  it('replaces an image that already finished loading broken (cached failure)', () => {
    const { root, img } = rootWith({ src: 'gone.png', alt: 'gone' });
    Object.defineProperty(img, 'complete', { value: true, configurable: true });
    Object.defineProperty(img, 'naturalWidth', { value: 0, configurable: true });
    decorateImages(root);
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('.au-md-img-fallback')).not.toBeNull();
  });

  it('leaves a successfully loaded image in place', () => {
    const { root, img } = rootWith({ src: 'ok.png', alt: 'ok' });
    Object.defineProperty(img, 'complete', { value: true, configurable: true });
    Object.defineProperty(img, 'naturalWidth', { value: 64, configurable: true });
    decorateImages(root);
    expect(root.querySelector('img')).toBe(img);
  });

  it('is idempotent — a second pass does not re-bind or re-decorate', () => {
    const { root, img } = rootWith({ src: 'pic.png', alt: 'first' });
    decorateImages(root);
    img.title = 'changed by app';
    decorateImages(root);
    expect(img.title).toBe('changed by app');
  });

  it('appends the tab workspace to .assets/ refs for non-default workspaces', () => {
    configureAssetImageWorkspace('club');
    const { root, img } = rootWith({ src: '.assets/9f31c2ae.png', alt: 'a' });
    decorateImages(root);
    expect(img.getAttribute('src')).toBe('.assets/9f31c2ae.png?preview=2048&ws=club');
  });

  it('leaves .assets/ refs untouched in the default workspace, and non-asset srcs always', () => {
    const a = rootWith({ src: '.assets/9f31c2ae.png', alt: 'a' });
    decorateImages(a.root);
    expect(a.img.getAttribute('src')).toBe('.assets/9f31c2ae.png?preview=2048');

    configureAssetImageWorkspace('club');
    const b = rootWith({ src: 'https://example.com/pic.png', alt: 'b' });
    decorateImages(b.root);
    expect(b.img.getAttribute('src')).toBe('https://example.com/pic.png');
    const c = rootWith({ src: '.assets/nested/9f31c2ae.png', alt: 'c' });
    decorateImages(c.root);
    expect(c.img.getAttribute('src')).toBe('.assets/nested/9f31c2ae.png');
  });
});
