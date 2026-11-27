import type { ImageEmbedStrategy } from './asset-src';

/** The asset-pipeline `put` the host injects to enable `assetFolder`. */
export type AssetPutFn = (
  bytes: Uint8Array,
  suggestedExt: string,
) => Promise<{ readonly asset: { readonly shortName: string }; readonly deduped: boolean }>;

/** Stable, browser-only configuration consumed by the image-insert extension. */
export interface ImageInsertOptions {
  readonly getStrategy: () => ImageEmbedStrategy;
  readonly setStrategy?: (strategy: ImageEmbedStrategy) => void;
  readonly putAsset?: AssetPutFn | undefined;
  readonly maxInlineBytes?: number;
  /** Contained editors always store images, including when a legacy preference requests inline data. */
  readonly managed?: boolean;
  readonly onError?: ((error: unknown) => void) | undefined;
}

/**
 * CM6-free host state. Keeping this in its own module lets apps configure image
 * insertion during boot without pulling CodeMirror into their initial bundle.
 */
export interface ImageInsertHost {
  readonly options: ImageInsertOptions;
  getStrategy(): ImageEmbedStrategy;
  setStrategy(strategy: ImageEmbedStrategy): void;
  seedStrategy(strategy: ImageEmbedStrategy): void;
  wire(deps: {
    readonly putAsset?: AssetPutFn;
    readonly persist?: (strategy: ImageEmbedStrategy) => void;
    readonly onError?: (error: unknown) => void;
  }): void;
}

export const createImageInsertHost = (initial: ImageEmbedStrategy, managed = false): ImageInsertHost => {
  let strategy = initial;
  let putAsset: AssetPutFn | undefined;
  let persist: ((next: ImageEmbedStrategy) => void) | undefined;
  let onError: ((error: unknown) => void) | undefined;
  const options: ImageInsertOptions = {
    managed,
    getStrategy: () => (managed ? 'assetFolder' : strategy),
    setStrategy: (next) => {
      strategy = next;
      persist?.(next);
    },
    get putAsset() {
      return putAsset;
    },
    get onError() {
      return onError;
    },
  };

  return {
    options,
    getStrategy: () => (managed ? 'assetFolder' : strategy),
    setStrategy: (next) => {
      strategy = next;
      persist?.(next);
    },
    seedStrategy: (next) => {
      strategy = next;
    },
    wire: (deps) => {
      putAsset = deps.putAsset ?? putAsset;
      persist = deps.persist ?? persist;
      onError = deps.onError ?? onError;
    },
  };
};
