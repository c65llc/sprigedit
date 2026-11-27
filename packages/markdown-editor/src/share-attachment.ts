import { prepareImage } from './image-prepare';
import { extForMime } from './shared/asset-names';
import type { ImageInsertHost } from './image-insert-host';

/** OS shares always copy images and opaque files into the app's asset pipeline. */
export const shareAttachment = async (file: File, host: ImageInsertHost): Promise<string> => {
  if (file.size > 32 * 1024 * 1024) throw new Error('Choose files smaller than 32 MB.');
  const put = host.options.putAsset;
  if (put === undefined) throw new Error('Attachment storage is unavailable. Reload to retry.');
  const image = extForMime(file.type) !== null;
  const blob = image ? await prepareImage(file, 2048, true) : file;
  const ext = image ? extForMime(blob.type) : 'bin';
  if (ext === null) throw new Error('This image format cannot be stored.');
  const ref = await put(new Uint8Array(await blob.arrayBuffer()), ext);
  const path = `.assets/${ref.asset.shortName}`;
  return image
    ? `![${
        file.name
          .replace(/\.[^.]+$/, '')
          .replace(/[[\]()\n\r\\]/g, ' ')
          .trim() || 'image'
      }](${path})`
    : `[${file.name.replace(/[[\]\\\n\r]/g, ' ')}](${path})`;
};
