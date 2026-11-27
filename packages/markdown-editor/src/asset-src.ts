// Workspace-aware resolution of `.assets/` image refs (B1, #1620).
//
// Markdown bodies reference asset-folder images RELATIVELY —
// `![alt](.assets/9f31c2ae.png)` — and every app deploys under a fixed base
// path with hash-fragment routing, so the browser already resolves the ref to
// `/<app>/.assets/9f31c2ae.png`, which the app's service worker serves from
// the OPFS bytes store. The ONE thing the relative ref cannot carry is the
// tab's workspace (`?ws=`, a query param by the #638 convention), so the
// rendered-DOM boundary appends it here for non-default workspaces.
//
// This module deliberately re-declares the tiny ref shape instead of importing
// `./shared/asset-names`, which keeps the two independent. Keep the regex in
// sync with `shared/asset-names.ts`.

/** `.assets/<8..64 hex>.<ext>` — the ledger-minted relative ref shape. */
const ASSET_SRC_RE = /^\.assets\/[0-9a-f]{8,64}\.[a-z0-9]{1,8}$/;

/** Mirrors the host asset pipeline's `ImageEmbedStrategy` (structural). */
export type ImageEmbedStrategy = 'link' | 'dataURI' | 'assetFolder';

// A tab carries exactly one workspace for its whole lifetime (#638), so a
// module-level configuration set once at app boot is sound — and keeps the
// deeply shared render path (`decorateImages` runs inside CM6 block widgets
// and the <Markdown> read view alike) free of per-call plumbing.
let workspaceParam: string | null = null;

/**
 * Configure the tab's workspace for asset-image resolution. Call once at app
 * boot with the booted workspace id; the reserved `default` (or omitting the
 * call) appends nothing — the service worker's route defaults the same way.
 */
export const configureAssetImageWorkspace = (workspaceId: string): void => {
  workspaceParam = workspaceId === 'default' || workspaceId === '' ? null : workspaceId;
};

/** True when a rendered `src` is a relative `.assets/` ref. */
export const isAssetImageSrc = (src: string): boolean => ASSET_SRC_RE.test(src);

/**
 * The workspace-resolved src for a rendered image, or `null` when `src` is not
 * an asset ref (or needs no rewrite). Pure given the configured workspace.
 */
export const resolveAssetImageSrc = (src: string): string | null => {
  if (!isAssetImageSrc(src)) return null;
  return `${src}?preview=2048${workspaceParam === null ? '' : `&ws=${encodeURIComponent(workspaceParam)}`}`;
};
