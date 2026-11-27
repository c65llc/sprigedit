import { describe, it, expect } from 'vitest';
import { ASSETS_DIR, isAssetShortName, assetPath, isAssetRefSrc, assetExt, assetMime, extForMime } from './asset-names';

describe('isAssetShortName', () => {
  it('accepts the ledger shape: 8..64 hex + normalized ext', () => {
    expect(isAssetShortName('9f31c2ae.png')).toBe(true);
    expect(isAssetShortName('9f31c2ae0.png')).toBe(true); // collision-extended prefix
    expect(isAssetShortName(`${'a'.repeat(64)}.webp`)).toBe(true);
    expect(isAssetShortName('0123abcd.heic')).toBe(true);
  });

  it('rejects everything that could escape or confuse a path boundary', () => {
    expect(isAssetShortName('')).toBe(false);
    expect(isAssetShortName('9f31c2a.png')).toBe(false); // 7 hex — below the minimum
    expect(isAssetShortName(`${'a'.repeat(65)}.png`)).toBe(false);
    expect(isAssetShortName('9F31C2AE.png')).toBe(false); // uppercase
    expect(isAssetShortName('9f31c2ae')).toBe(false); // no ext
    expect(isAssetShortName('9f31c2ae.')).toBe(false);
    expect(isAssetShortName('../9f31c2ae.png')).toBe(false);
    expect(isAssetShortName('a/9f31c2ae.png')).toBe(false);
    expect(isAssetShortName('9f31c2ae.png/x')).toBe(false);
    expect(isAssetShortName('9f31c2ae.p ng')).toBe(false);
  });
});

describe('asset refs', () => {
  it('builds and recognizes .assets/<shortName> refs', () => {
    expect(assetPath('9f31c2ae.png')).toBe('.assets/9f31c2ae.png');
    expect(isAssetRefSrc('.assets/9f31c2ae.png')).toBe(true);
  });

  it('rejects non-asset srcs', () => {
    expect(isAssetRefSrc('https://x/.assets/9f31c2ae.png')).toBe(false);
    expect(isAssetRefSrc('.assets/nested/9f31c2ae.png')).toBe(false);
    expect(isAssetRefSrc('.assets/../secret.png')).toBe(false);
    expect(isAssetRefSrc('assets/9f31c2ae.png')).toBe(false);
    expect(isAssetRefSrc(`${ASSETS_DIR}/`)).toBe(false);
  });
});

describe('ext + mime mapping', () => {
  it('extracts the lowercased extension', () => {
    expect(assetExt('9f31c2ae.PNG')).toBe('png');
    expect(assetExt('photo.final.jpg')).toBe('jpg');
    expect(assetExt('noext')).toBe('');
    expect(assetExt('trailingdot.')).toBe('');
  });

  it('maps the allowlisted extensions to image MIME types', () => {
    expect(assetMime('a1b2c3d4.png')).toBe('image/png');
    expect(assetMime('a1b2c3d4.jpg')).toBe('image/jpeg');
    expect(assetMime('a1b2c3d4.svg')).toBe('image/svg+xml');
    expect(assetMime('a1b2c3d4.heic')).toBe('image/heic');
    expect(assetMime('a1b2c3d4.bin')).toBe('application/octet-stream');
  });

  it('serves m4a voice notes as audio/mp4', () => {
    expect(assetMime('a1b2c3d4.m4a')).toBe('audio/mp4');
    expect(isAssetShortName('a1b2c3d4.m4a')).toBe(true);
  });

  it('maps browser MIME types to the ledger-normalized suggested ext', () => {
    expect(extForMime('image/png')).toBe('png');
    expect(extForMime('image/jpeg')).toBe('jpg');
    expect(extForMime('IMAGE/JPEG')).toBe('jpg');
    expect(extForMime('image/heif')).toBe('heic');
    expect(extForMime('image/svg+xml')).toBe('svg');
    expect(extForMime('application/pdf')).toBeNull();
    expect(extForMime('text/plain')).toBeNull();
  });
});
