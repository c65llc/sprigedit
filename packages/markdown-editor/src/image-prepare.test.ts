import { afterEach, describe, expect, it, vi } from 'vitest';
import { configureImagePreparation, prepareImage } from './image-prepare';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  configureImagePreparation({ keepOriginalForStorage: () => false });
});
const raster = (width: number, height: number, output: Blob | null) => {
  const bitmap = { width, height, close: vi.fn() };
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => callback(output));
  return bitmap;
};
describe('bounded image preparation', () => {
  it('rejects excessive input even when the host policy keeps originals', async () => {
    configureImagePreparation({ keepOriginalForStorage: () => true });
    const file = new File(['x'], 'photo.jpg', { type: 'image/jpeg' });
    Object.defineProperty(file, 'size', { value: 32 * 1024 * 1024 + 1 });
    await expect(prepareImage(file, 2048, true)).rejects.toThrow('32 MB');
  });
  it('keeps the original only when the host policy says so, and only for storage', async () => {
    configureImagePreparation({ keepOriginalForStorage: () => true });
    const file = new File(['photo'], 'photo.jpg', { type: 'image/jpeg' });
    raster(4096, 2048, new Blob(['preview'], { type: 'image/webp' }));
    expect(await prepareImage(file, 2048, true)).toBe(file);
    expect((await prepareImage(file)).type).toBe('image/webp');
  });
  it('reduces stored images when no host has configured a policy', async () => {
    vi.resetModules();
    const unconfigured = await import('./image-prepare');
    raster(4096, 2048, new Blob(['preview'], { type: 'image/webp' }));
    const file = new File(['photo'], 'photo.jpg', { type: 'image/jpeg' });
    expect((await unconfigured.prepareImage(file, 2048, true)).type).toBe('image/webp');
  });
  it('bounds dimensions even when the encoded result is larger', async () => {
    const bitmap = raster(8000, 4000, new Blob(['larger than input'], { type: 'image/webp' }));
    const result = await prepareImage(new File(['x'], 'photo.png', { type: 'image/png' }));
    expect(result.type).toBe('image/webp');
    expect(bitmap.close).toHaveBeenCalledOnce();
  });
  it('retains small rasters and closes the decoder', async () => {
    const bitmap = raster(20, 10, null);
    const file = new File(['x'], 'photo.png', { type: 'image/png' });
    expect(await prepareImage(file)).toBe(file);
    expect(bitmap.close).toHaveBeenCalledOnce();
  });
  it('keeps animation and vectors intact', async () => {
    const file = new File(['x'], 'drawing.svg', { type: 'image/svg+xml' });
    expect(await prepareImage(file)).toBe(file);
  });
  it('retains the original when recompression grows it without resizing', async () => {
    raster(20, 10, new Blob([new Uint8Array(150000)], { type: 'image/webp' }));
    const bytes = new Uint8Array(100000);
    const header = new DataView(bytes.buffer);
    header.setUint32(0, 0x89504e47);
    header.setUint32(4, 0x0d0a1a0a);
    header.setUint32(16, 20);
    header.setUint32(20, 10);
    const file = new File([bytes], 'photo.png', { type: 'image/png' });
    expect(await prepareImage(file)).toBe(file);
  });
  it('crops the center square when requested', async () => {
    raster(800, 400, new Blob(['crop'], { type: 'image/webp' }));
    const file = new File(['x'], 'photo.png', { type: 'image/png' });
    expect((await prepareImage(file, 2048, false, true)).type).toBe('image/webp');
  });
  it('rejects unknown large raster headers before invoking a decoder', async () => {
    const decode = vi.fn();
    vi.stubGlobal('createImageBitmap', decode);
    await expect(prepareImage(new File([new Uint8Array(100000)], 'bad.png', { type: 'image/png' }))).rejects.toThrow(
      'dimensions',
    );
    expect(decode).not.toHaveBeenCalled();
  });
  it('reports encoder failure and releases its raster', async () => {
    const bitmap = raster(4000, 2000, null);
    await expect(prepareImage(new File(['x'], 'photo.png', { type: 'image/png' }))).rejects.toThrow('resized');
    expect(bitmap.close).toHaveBeenCalledOnce();
  });
  it('reports unavailable canvas and releases its raster', async () => {
    const bitmap = raster(4000, 2000, null);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    await expect(prepareImage(new File(['x'], 'photo.png', { type: 'image/png' }))).rejects.toThrow('unavailable');
    expect(bitmap.close).toHaveBeenCalledOnce();
  });
});
