import { imageDimensions } from './shared/image-dimensions';

export const REDUCE_IMAGE_STORAGE_KEY = 'amicus:images-reduce-storage';

interface ImagePreparationPolicy {
  /** True when a stored image should keep its original bytes instead of being reduced. */
  readonly keepOriginalForStorage: () => boolean;
}

let policy: ImagePreparationPolicy = { keepOriginalForStorage: () => false };

/** Let the host application decide what the editor cannot know, such as plan entitlements. */
export const configureImagePreparation = (next: ImagePreparationPolicy): void => {
  policy = next;
};

/** Prepare a bounded raster for storage and display. Animation and SVG remain intact. */
export const prepareImage = async (
  file: File,
  maxDimension = 2048,
  forStorage = false,
  cropSquare = false,
): Promise<Blob> => {
  if (file.size > 32 * 1024 * 1024) throw new Error('Choose an image smaller than 32 MB.');
  if (!cropSquare && forStorage && policy.keepOriginalForStorage()) return file;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || typeof createImageBitmap !== 'function')
    return file;
  const dimensions = imageDimensions(new Uint8Array(await file.slice(0, 1024 * 1024).arrayBuffer()));
  if (dimensions === null && file.size > 96 * 1024)
    throw new Error('Could not read image dimensions. Choose another image or crop it first.');
  const sample = dimensions === null ? 1 : Math.min(1, maxDimension / Math.max(dimensions.width, dimensions.height));
  const bitmap = await createImageBitmap(
    file,
    dimensions === null
      ? undefined
      : {
          resizeWidth: Math.max(1, Math.round(dimensions.width * sample)),
          resizeHeight: Math.max(1, Math.round(dimensions.height * sample)),
          resizeQuality: 'high',
        },
  );
  try {
    if (
      !cropSquare &&
      sample === 1 &&
      bitmap.width <= maxDimension &&
      bitmap.height <= maxDimension &&
      file.size <= 96 * 1024
    )
      return file;
    const width = cropSquare ? Math.min(bitmap.width, bitmap.height) : bitmap.width;
    const height = cropSquare ? width : bitmap.height;
    const scale = Math.min(1, maxDimension / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('Image resizing is unavailable.');
    context.drawImage(
      bitmap,
      (bitmap.width - width) / 2,
      (bitmap.height - height) / 2,
      width,
      height,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    const reduced = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => {
          if (blob === null) reject(new Error('The image could not be resized.'));
          else resolve(blob);
        },
        'image/webp',
        0.82,
      ),
    );
    return cropSquare || sample < 1 || scale < 1 || reduced.size < file.size ? reduced : file;
  } finally {
    bitmap.close();
  }
};
