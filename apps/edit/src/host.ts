import { rememberHandle, recallHandle } from './handles';
import { invoke, isTauri } from '@tauri-apps/api/core';

export interface FileEntry {
  id: string;
  name: string;
  path: string;
}
export interface OpenedFile {
  entry: FileEntry;
  text: string;
}
export interface FileHost {
  readonly desktop: boolean;
  readonly folders: boolean;
  canWrite(entry: FileEntry): boolean;
  reconnect(entry: FileEntry): Promise<boolean>;
  open(): Promise<OpenedFile[]>;
  folder(): Promise<FileEntry[]>;
  read(entry: FileEntry): Promise<string>;
  write(entry: FileEntry, text: string, expected: string): Promise<FileEntry | null>;
  saveAs(name: string, text: string): Promise<FileEntry | null>;
  asset(entry: FileEntry, relative: string): Promise<string>;
}
interface Writable {
  write(text: string): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}
interface FileHandle {
  queryPermission?: (options: { mode: 'readwrite' }) => Promise<string>;
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<Writable>;
}
interface DirectoryHandle {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<FileHandle | DirectoryHandle>;
  getDirectoryHandle(name: string): Promise<DirectoryHandle>;
  getFileHandle(name: string): Promise<FileHandle>;
}
interface PickerWindow {
  showOpenFilePicker?: (options: unknown) => Promise<FileHandle[]>;
  showSaveFilePicker?: (options: unknown) => Promise<FileHandle>;
  showDirectoryPicker?: () => Promise<DirectoryHandle>;
}
const pickers = window as unknown as PickerWindow;
const markdown = /\.(md|markdown|mdown|txt)$/i;
const MAX_BYTES = 8 * 1024 * 1024;
const types = [{ description: 'Markdown', accept: { 'text/markdown': ['.md', '.markdown', '.txt'] } }];
export const cancelled = (error: unknown): boolean => error instanceof DOMException && error.name === 'AbortError';

async function textFile(file: File): Promise<string> {
  if (file.size > MAX_BYTES) throw new Error('This file is larger than 8 MB. Open a smaller document.');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error('This file is not UTF-8 text. Convert its encoding before opening it.');
  }
  if (text.includes('\0')) throw new Error('This is a binary file. Choose a Markdown or text file.');
  return text;
}
const dataUrl = (file: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('The image could not be decoded.'));
    reader.onerror = () => reject(new Error('The image could not be read.'));
    reader.readAsDataURL(file);
  });

/** Normalise only relative paths; no URL, absolute path or traversal outside the folder. */
export function relativeParts(path: string): string[] {
  const decoded = decodeURIComponent(path);
  if (/^[a-z][a-z\d+.-]*:|^[\\/]/i.test(decoded)) throw new Error('Only relative image paths are supported.');
  const parts: string[] = [];
  for (const part of decoded.replaceAll('\\', '/').split('/')) {
    if (part === '..') {
      if (!parts.length) throw new Error('The image is outside this folder.');
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts;
}

class BrowserHost implements FileHost {
  readonly desktop = false;
  readonly folders = !!pickers.showDirectoryPicker;
  private handles = new Map<string, FileHandle>();
  private files = new Map<string, File>();
  private parents = new Map<string, DirectoryHandle>();

  async reconnect(entry: FileEntry): Promise<boolean> {
    try {
      const saved = await recallHandle(entry.id);
      if (!saved || typeof saved !== 'object' || !('handle' in saved)) return false;
      const handle = saved.handle as FileHandle;
      if (handle.kind !== 'file' || (await handle.queryPermission?.({ mode: 'readwrite' })) !== 'granted') return false;
      this.handles.set(entry.id, handle);
      if ('parent' in saved && saved.parent) this.parents.set(entry.id, saved.parent as DirectoryHandle);
      return true;
    } catch {
      return false;
    }
  }
  canWrite(entry: FileEntry): boolean {
    return this.handles.has(entry.id);
  }
  private entry(name: string, path = name): FileEntry {
    return { id: crypto.randomUUID(), name, path };
  }
  async open(): Promise<OpenedFile[]> {
    if (pickers.showOpenFilePicker) {
      const handles = await pickers.showOpenFilePicker({ multiple: true, types });
      return Promise.all(
        handles.map(async (handle) => {
          const entry = this.entry(handle.name);
          this.handles.set(entry.id, handle);
          void rememberHandle(entry.id, handle).catch(() => undefined);
          return { entry, text: await textFile(await handle.getFile()) };
        }),
      );
    }
    const files = await new Promise<File[]>((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.md,.markdown,.mdown,.txt';
      input.multiple = true;
      input.addEventListener(
        'change',
        () => {
          resolve(Array.from(input.files ?? []));
          input.remove();
        },
        { once: true },
      );
      input.addEventListener(
        'cancel',
        () => {
          // Some browsers deliver cancel immediately before change. Read the
          // final FileList after the picker closes so selection can settle.
          setTimeout(() => {
            resolve(Array.from(input.files ?? []));
            input.remove();
          }, 200);
        },
        { once: true },
      );
      input.hidden = true;
      document.body.append(input);
      input.click();
    });
    return Promise.all(
      files.map(async (file) => {
        const entry = this.entry(file.name);
        this.files.set(entry.id, file);
        return { entry, text: await textFile(file) };
      }),
    );
  }
  async folder(): Promise<FileEntry[]> {
    if (!pickers.showDirectoryPicker)
      throw new Error('Folders are unavailable in this browser. Use Open to import files.');
    const root = await pickers.showDirectoryPicker();
    const entries: FileEntry[] = [];
    const walk = async (dir: DirectoryHandle, prefix: string, depth: number): Promise<void> => {
      if (depth > 20) return;
      for await (const handle of dir.values()) {
        if (entries.length >= 2000)
          throw new Error('This folder has more than 2,000 documents. Choose a smaller folder.');
        if (handle.name.startsWith('.')) continue;
        const path = `${prefix}${handle.name}`;
        if (handle.kind === 'directory') await walk(handle, `${path}/`, depth + 1);
        else if (markdown.test(handle.name)) {
          const entry = this.entry(handle.name, path);
          this.handles.set(entry.id, handle);
          void rememberHandle(entry.id, handle).catch(() => undefined);
          this.parents.set(entry.id, dir);
          void rememberHandle(entry.id, handle, dir).catch(() => undefined);
          entries.push(entry);
        }
      }
    };
    await walk(root, `${root.name}/`, 0);
    return entries.sort((a, b) => a.path.localeCompare(b.path));
  }
  async read(entry: FileEntry): Promise<string> {
    const handle = this.handles.get(entry.id);
    const file = handle ? await handle.getFile() : this.files.get(entry.id);
    if (!file) throw new Error('Reopen this file to reconnect it. Your recovered text is still here.');
    return textFile(file);
  }
  async write(entry: FileEntry, text: string, expected: string): Promise<FileEntry | null> {
    const handle = this.handles.get(entry.id);
    if (!handle) {
      const saved = await this.saveAs(entry.name, text);
      return saved;
    }
    if ((await this.read(entry)) !== expected)
      throw new Error('This file changed outside Sprig Edit. Use Save as to preserve your edits, or reopen the file.');
    const writer = await handle.createWritable();
    try {
      await writer.write(text);
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => undefined);
      throw error;
    }
    return entry;
  }
  async saveAs(name: string, text: string): Promise<FileEntry | null> {
    if (pickers.showSaveFilePicker) {
      const handle = await pickers.showSaveFilePicker({ suggestedName: name, types });
      const writer = await handle.createWritable();
      try {
        await writer.write(text);
        await writer.close();
      } catch (error) {
        await writer.abort().catch(() => undefined);
        throw error;
      }
      const entry = this.entry(handle.name);
      this.handles.set(entry.id, handle);
      void rememberHandle(entry.id, handle).catch(() => undefined);
      return entry;
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    // A download cannot acknowledge a disk write. Keep the recovery buffer dirty.
    return null;
  }
  async asset(entry: FileEntry, relative: string): Promise<string> {
    let dir = this.parents.get(entry.id);
    if (!dir) throw new Error('Open the containing folder to display relative images.');
    const parts = relativeParts(relative);
    const name = parts.pop();
    if (!name || !/\.(png|jpe?g|webp|gif|avif)$/i.test(name)) throw new Error('Unsupported image type.');
    for (const part of parts) dir = await dir.getDirectoryHandle(part);
    const file = await (await dir.getFileHandle(name)).getFile();
    if (file.size > MAX_BYTES) throw new Error('The image is larger than 8 MB.');
    return dataUrl(file);
  }
}

class DesktopHost implements FileHost {
  readonly desktop = true;
  readonly folders = true;
  reconnect(_entry: FileEntry): Promise<boolean> {
    return Promise.resolve(false);
  }
  canWrite(_entry: FileEntry): boolean {
    return true;
  }
  open(): Promise<OpenedFile[]> {
    return invoke('choose_files');
  }
  folder(): Promise<FileEntry[]> {
    return invoke('choose_folder');
  }
  read(entry: FileEntry): Promise<string> {
    return invoke('read_document', { id: entry.id });
  }
  write(entry: FileEntry, text: string, expected: string): Promise<FileEntry | null> {
    return invoke('write_document', { id: entry.id, text, expected });
  }
  saveAs(name: string, text: string): Promise<FileEntry | null> {
    return invoke('save_document', { name, text });
  }
  asset(entry: FileEntry, relative: string): Promise<string> {
    return invoke('read_asset', { id: entry.id, relative });
  }
}
export const host: FileHost = isTauri() ? new DesktopHost() : new BrowserHost();
