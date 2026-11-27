import { afterEach, expect, it, vi } from 'vitest';
import { createImageInsertHost } from './image-insert-host';
import { shareAttachment } from './share-attachment';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});
const storage = () => {
  const host = createImageInsertHost('dataURI');
  const putAsset = vi.fn().mockResolvedValue({ asset: { shortName: 'abc.png' }, deduped: false });
  host.wire({ putAsset });
  return { host, putAsset };
};
it('copies images to assets even with an inline preference and sanitizes the label', async () => {
  vi.stubGlobal('createImageBitmap', undefined);
  const { host, putAsset } = storage();
  const result = await shareAttachment(new File(['image'], 'photo[1].png', { type: 'image/png' }), host);
  expect(result).toBe('![photo 1](.assets/abc.png)');
  expect(putAsset).toHaveBeenCalledWith(new Uint8Array([105, 109, 97, 103, 101]), 'png');
});
it('copies generic files as opaque assets without allowing filename markdown injection', async () => {
  const { host, putAsset } = storage();
  const result = await shareAttachment(new File(['document'], 'receipt[link].pdf', { type: 'application/pdf' }), host);
  expect(result).toBe('[receipt link .pdf](.assets/abc.png)');
  expect(putAsset.mock.calls[0]?.[1]).toBe('bin');
});
it('uses a readable fallback image label', async () => {
  vi.stubGlobal('createImageBitmap', undefined);
  const { host } = storage();
  expect(await shareAttachment(new File(['image'], '.png', { type: 'image/png' }), host)).toBe(
    '![image](.assets/abc.png)',
  );
});
it('rejects oversized input and unavailable storage before attempting an asset write', async () => {
  const { host, putAsset } = storage();
  const file = new File(['x'], 'large.png', { type: 'image/png' });
  Object.defineProperty(file, 'size', { value: 32 * 1024 * 1024 + 1 });
  await expect(shareAttachment(file, host)).rejects.toThrow('32 MB');
  expect(putAsset).not.toHaveBeenCalled();
  await expect(shareAttachment(new File(['x'], 'x.txt'), createImageInsertHost('dataURI'))).rejects.toThrow(
    'storage is unavailable',
  );
});
it('propagates failed writes so the durable share receipt can be retried', async () => {
  const { host, putAsset } = storage();
  putAsset.mockRejectedValue(new Error('disk full'));
  await expect(shareAttachment(new File(['x'], 'x.txt'), host)).rejects.toThrow('disk full');
});
