// Pure naming/typing helpers for the asset layer (B1, #1620). The NAMES are
// minted by the Rust core (`amicus-markdown`'s `asset_short_name`: an 8-hex-
// minimum prefix of the full sha256 plus a normalized extension) — this module
// only recognizes and classifies them on the web side. Keep the shape in sync
// with that crate's `assets.rs`.

/** The hidden folder every content-addressed asset lives under (mirror + refs). */
export const ASSETS_DIR = '.assets';

/**
 * The short-name shape the Rust ledger mints: an 8..64 lowercase-hex prefix of
 * the content sha256, a dot, and a normalized lowercase extension. Used as a
 * defense-in-depth gate wherever a name crosses a trust boundary (the
 * service-worker route, the OPFS store, disk adoption) — anything else (path
 * separators, dot-segments, uppercase) is rejected, not normalized.
 */
const SHORT_NAME_RE = /^[0-9a-f]{8,64}\.[a-z0-9]{1,8}$/;

/** True when `name` is a well-formed ledger short name (`9f31c2ae.png`). */
export const isAssetShortName = (name: string): boolean => SHORT_NAME_RE.test(name);

/** The `.assets/<shortName>` relative ref as it appears in markdown + on disk. */
export const assetPath = (shortName: string): string => `${ASSETS_DIR}/${shortName}`;

/**
 * True when a markdown image `src` is a relative asset-folder ref
 * (`.assets/<shortName>`, exactly one level deep, well-formed short name).
 */
export const isAssetRefSrc = (src: string): boolean =>
  src.startsWith(`${ASSETS_DIR}/`) && isAssetShortName(src.slice(ASSETS_DIR.length + 1));

/** Lowercased extension of a file name (after the last dot), or `''`. */
export const assetExt = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot === -1 || dot === name.length - 1 ? '' : name.slice(dot + 1).toLowerCase();
};

/**
 * MIME types for the ledger's normalized extension allowlist (images, plus
 * `m4a` voice notes — `normalize_asset_ext` in the Rust core rejects
 * everything else at `put`).
 */
const ASSET_MIME = new Map<string, string>([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['svg', 'image/svg+xml'],
  ['heic', 'image/heic'],
  ['m4a', 'audio/mp4'],
]);

/** The MIME type for an asset short name, from its extension. */
export const assetMime = (shortName: string): string =>
  ASSET_MIME.get(assetExt(shortName)) ?? 'application/octet-stream';

/**
 * Maps a browser MIME type to the suggested extension the ledger's
 * `normalize_asset_ext` accepts, or `null` for non-image payloads. `image/jpeg`
 * normalizes to `jpg`, `image/heif` to `heic` (the Rust side does the same).
 */
export const extForMime = (mime: string): string | null => {
  switch (mime.toLowerCase()) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpg';
    case 'image/gif':
      return 'gif';
    case 'image/webp':
      return 'webp';
    case 'image/svg+xml':
      return 'svg';
    case 'image/heic':
    case 'image/heif':
      return 'heic';
    default:
      return null;
  }
};
