import { describe, it, expect, beforeEach } from 'vitest';
import { configureAssetImageWorkspace, isAssetImageSrc, resolveAssetImageSrc } from './asset-src';

describe('asset image src resolution (B1)', () => {
  beforeEach(() => configureAssetImageWorkspace('default'));

  it('recognizes ledger-shaped .assets/ refs only', () => {
    expect(isAssetImageSrc('.assets/9f31c2ae.png')).toBe(true);
    expect(isAssetImageSrc(`.assets/${'a'.repeat(64)}.webp`)).toBe(true);
    expect(isAssetImageSrc('.assets/9f31c2a.png')).toBe(false); // 7 hex
    expect(isAssetImageSrc('.assets/nested/9f31c2ae.png')).toBe(false);
    expect(isAssetImageSrc('.assets/../x.png')).toBe(false);
    expect(isAssetImageSrc('https://x/.assets/9f31c2ae.png')).toBe(false);
    expect(isAssetImageSrc('pic.png')).toBe(false);
  });

  it('appends ?ws= only for a configured non-default workspace', () => {
    expect(resolveAssetImageSrc('.assets/9f31c2ae.png')).toBe('.assets/9f31c2ae.png?preview=2048');
    configureAssetImageWorkspace('club');
    expect(resolveAssetImageSrc('.assets/9f31c2ae.png')).toBe('.assets/9f31c2ae.png?preview=2048&ws=club');
    expect(resolveAssetImageSrc('pic.png')).toBeNull();
    configureAssetImageWorkspace('default');
    expect(resolveAssetImageSrc('.assets/9f31c2ae.png')).toBe('.assets/9f31c2ae.png?preview=2048');
  });
});
