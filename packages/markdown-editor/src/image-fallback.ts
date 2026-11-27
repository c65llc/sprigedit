// Image decoration for rendered markdown (#573, chip redesigned for B1): the
// shared markdown-it pipeline already renders `![alt](src)` to an `<img>`
// (DOMPurify keeps the tag), so this module only adds the graceful degradation
// around it — alt text surfaced as a tooltip/accessible label, lazy loading,
// workspace-resolved `.assets/` refs, and the broken-ref chip when the image
// fails to load. A failure includes CSP-blocked remote images (the apps ship
// `img-src 'self' data:`) AND a missing `.assets/` file: broken, missing, and
// CSP-blocked are ONE designed state (image-handling extraction Res 5) — a
// quiet dashed chip carrying the name, the path, and a single "re-link" word.
// No --danger anywhere: broken is a designed state, red stays destructive-only.
//
// The document source is never touched — decoration is display-only DOM work on
// the rendered tree, so round-trip losslessness holds by construction.

import { resolveAssetImageSrc } from './asset-src';

/** The bubbling event a "re-link" click dispatches; apps may listen and route. */
export const IMG_RELINK_EVENT = 'au-img-relink';

/** Detail carried by an {@link IMG_RELINK_EVENT}. */
export interface ImgRelinkDetail {
  readonly src: string;
  readonly alt: string;
}

/** The 16px broken-image glyph (stroke 1.5, no exclamation — a slashed frame). */
const brokenGlyph = (doc: Document): SVGSVGElement => {
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('au-md-img-fallback__glyph');
  const frame = doc.createElementNS('http://www.w3.org/2000/svg', 'rect');
  frame.setAttribute('x', '1.75');
  frame.setAttribute('y', '2.75');
  frame.setAttribute('width', '12.5');
  frame.setAttribute('height', '10.5');
  frame.setAttribute('rx', '1.5');
  const hill = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
  hill.setAttribute('d', 'M4.5 10.5l2.4-2.8 1.9 2.2 1.4-1.4 1.3 1.6');
  const slash = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
  slash.setAttribute('d', 'M2.5 14.5l11-13');
  svg.append(frame, hill, slash);
  return svg;
};

/** Replace a broken `<img>` with the designed broken/missing/CSP-blocked chip. */
const replaceWithFallback = (img: HTMLImageElement): void => {
  const doc = img.ownerDocument;
  const src = img.dataset['originalSrc'] ?? img.getAttribute('src') ?? '';
  const alt = img.alt;
  // Display name: the alt text, else the file name from the src.
  const name = alt !== '' ? alt : (src.split('/').pop() ?? src);

  const fallback = doc.createElement('span');
  fallback.className = 'au-md-img-fallback';
  // role=group (not role=img): the chip carries a focusable action, which an
  // image role would hide from assistive tech.
  fallback.setAttribute('role', 'group');
  fallback.setAttribute('aria-label', `Image unavailable: ${name}`);
  fallback.title = `Image unavailable: ${name}`;

  const text = doc.createElement('span');
  text.className = 'au-md-img-fallback__text';
  const nameEl = doc.createElement('span');
  nameEl.className = 'au-md-img-fallback__name';
  nameEl.textContent = name;
  const pathEl = doc.createElement('span');
  pathEl.className = 'au-md-img-fallback__path';
  pathEl.textContent = src === '' ? 'missing' : `${src} — missing`;
  text.append(nameEl, pathEl);

  // The single word action (extraction: word-actions everywhere, no icon
  // buttons). Dispatches a bubbling event; the app decides what re-linking
  // means for it (today: surfaced for future wiring, harmless by default).
  const relink = doc.createElement('button');
  relink.type = 'button';
  relink.className = 'au-md-img-fallback__relink';
  relink.textContent = 're-link';
  relink.setAttribute('aria-label', `Re-link image: ${name}`);
  relink.addEventListener('click', () => {
    const detail: ImgRelinkDetail = { src, alt };
    fallback.dispatchEvent(new CustomEvent<ImgRelinkDetail>(IMG_RELINK_EVENT, { detail, bubbles: true }));
  });

  fallback.append(brokenGlyph(doc), text, relink);
  img.replaceWith(fallback);
};

/**
 * Decorate every `<img>` under `root`: `.assets/` refs get the tab's workspace
 * appended (`asset-src.ts`), alt text becomes the tooltip (unless the author
 * set an explicit title), loading turns lazy, and a load failure — missing
 * file, bad URL, or a CSP-blocked remote image — swaps in the designed broken
 * chip. Idempotent via a `data-au-img` marker.
 */
export const decorateImages = (root: HTMLElement): void => {
  for (const img of Array.from(root.querySelectorAll('img'))) {
    if (img.dataset.auImg === 'true') continue;
    img.dataset.auImg = 'true';
    // Workspace-resolve BEFORE the load checks below, so a non-default
    // workspace's asset fetch goes to the right store from the first paint.
    const raw = img.getAttribute('src');
    if (raw !== null) {
      const resolved = resolveAssetImageSrc(raw);
      if (resolved !== null) {
        img.dataset['originalSrc'] = raw;
        img.setAttribute('src', resolved);
      }
    }
    img.loading = 'lazy';
    if (img.title === '' && img.alt !== '') img.title = img.alt;
    // An image that already finished loading with no pixels is broken (e.g. a
    // cached failure) — the error event has long fired, so check directly.
    if (img.complete && img.naturalWidth === 0 && img.getAttribute('src') !== null) {
      replaceWithFallback(img);
      continue;
    }
    img.addEventListener('error', () => replaceWithFallback(img), { once: true });
  }
};
