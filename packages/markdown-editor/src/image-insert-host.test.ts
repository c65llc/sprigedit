import { describe, it, expect, vi } from 'vitest';
import { createImageInsertHost, type AssetPutFn } from './image-insert-host';

describe('createImageInsertHost', () => {
  it('seeds, reads and persists the strategy through both the host and its options', () => {
    const persist = vi.fn();
    const host = createImageInsertHost('link');
    expect(host.getStrategy()).toBe('link');
    expect(host.options.getStrategy()).toBe('link');

    host.seedStrategy('dataURI'); // a load, not a choice: nothing persists
    expect(host.options.getStrategy()).toBe('dataURI');

    host.wire({ persist });
    host.setStrategy('assetFolder');
    expect(host.getStrategy()).toBe('assetFolder');
    host.options.setStrategy?.('link');
    expect(host.getStrategy()).toBe('link');
    expect(persist.mock.calls).toEqual([['assetFolder'], ['link']]);
  });

  it('setting the strategy before anything is wired stays local', () => {
    const host = createImageInsertHost('link');
    expect(() => host.setStrategy('dataURI')).not.toThrow();
    expect(() => host.options.setStrategy?.('assetFolder')).not.toThrow();
    expect(host.getStrategy()).toBe('assetFolder');
  });

  it('a managed host always stores into the asset folder', () => {
    const host = createImageInsertHost('dataURI', true);
    expect(host.options.managed).toBe(true);
    expect(host.getStrategy()).toBe('assetFolder');
    expect(host.options.getStrategy()).toBe('assetFolder');
    host.setStrategy('link');
    expect(host.options.getStrategy()).toBe('assetFolder');
  });

  it('exposes the wired asset put and error sink lazily, and a later partial wire keeps them', () => {
    const host = createImageInsertHost('assetFolder');
    expect(host.options.putAsset).toBeUndefined();
    expect(host.options.onError).toBeUndefined();

    const putAsset: AssetPutFn = () => Promise.resolve({ asset: { shortName: 'a.png' }, deduped: false });
    const onError = vi.fn();
    host.wire({ putAsset, onError });
    expect(host.options.putAsset).toBe(putAsset);
    expect(host.options.onError).toBe(onError);

    host.wire({ persist: () => {} });
    expect(host.options.putAsset).toBe(putAsset);
    expect(host.options.onError).toBe(onError);
  });
});
