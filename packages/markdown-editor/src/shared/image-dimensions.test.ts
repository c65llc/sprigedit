import { describe, expect, it } from 'vitest';
import { imageDimensions } from './image-dimensions';

describe('bounded raster header reads', () => {
  it('reads PNG dimensions without raster decoding', () => {
    const bytes = new Uint8Array(24);
    const v = new DataView(bytes.buffer);
    v.setUint32(0, 0x89504e47);
    v.setUint32(4, 0x0d0a1a0a);
    v.setUint32(16, 12000);
    v.setUint32(20, 8000);
    expect(imageDimensions(bytes)).toEqual({ width: 12000, height: 8000 });
    v.setUint32(16, 0);
    expect(imageDimensions(bytes)).toBeNull();
  });
  it('reads JPEG through metadata segments and rejects truncation', () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 4, 0, 0, 0xff, 0xc2, 0, 7, 8, 0x10, 0, 0x20, 0]);
    expect(imageDimensions(bytes)).toEqual({ width: 8192, height: 4096 });
    expect(imageDimensions(bytes.slice(0, 14))).toBeNull();
    expect(imageDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 1]))).toBeNull();
    expect(imageDimensions(new Uint8Array([0xff, 0xd8, 0, 0, 0, 2]))).toBeNull();
    expect(imageDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 2]))).toBeNull();
  });
  it('reads all three WebP header forms', () => {
    const bytes = new Uint8Array(30);
    const v = new DataView(bytes.buffer);
    v.setUint32(0, 0x52494646);
    v.setUint32(8, 0x57454250);
    v.setUint32(12, 0x56503858);
    bytes[24] = 99;
    bytes[27] = 49;
    expect(imageDimensions(bytes)).toEqual({ width: 100, height: 50 });
    v.setUint32(12, 0x56503820);
    bytes[23] = 0x9d;
    bytes[24] = 1;
    bytes[25] = 0x2a;
    v.setUint16(26, 100, true);
    v.setUint16(28, 50, true);
    expect(imageDimensions(bytes)).toEqual({ width: 100, height: 50 });
    v.setUint32(12, 0x5650384c);
    bytes[20] = 0x2f;
    v.setUint32(21, 99 | (49 << 14), true);
    expect(imageDimensions(bytes)).toEqual({ width: 100, height: 50 });
    bytes[20] = 0;
    expect(imageDimensions(bytes)).toBeNull();
    v.setUint32(12, 0);
    expect(imageDimensions(bytes)).toBeNull();
  });
  it('declines unrecognized and short inputs', () => {
    expect(imageDimensions(new Uint8Array(2))).toBeNull();
    expect(imageDimensions(new Uint8Array(30))).toBeNull();
  });
});
