import type { FileEntry, OpenedFile } from './host';
export interface Document {
  id: string;
  name: string;
  text: string;
  savedText: string;
  entry?: FileEntry;
}
export interface Session {
  documents: Document[];
  active: string;
}
export const SESSION_KEY = 'sprig:standalone:session:v1';
export const WELCOME = `# A little room to think

Your words, in plain Markdown.

## Make yourself at home

- [x] Write something
- [ ] Explore the toolbar
- [ ] Switch to Source to see the Markdown
- [ ] Keep your notes local and in your control

| Feature | Details |
| --- | --- |
| Local-first | Your files stay on your device. |
| Open source | Free, transparent, and yours to build on. |
`;
export function scratch(text = '', name = 'Untitled.md'): Document {
  return { id: crypto.randomUUID(), name, text, savedText: '' };
}
export function opened(file: OpenedFile): Document {
  return { id: file.entry.id, name: file.entry.name, text: file.text, savedText: file.text, entry: file.entry };
}
export function initialSession(): Session {
  const doc = scratch(WELCOME, 'Welcome.md');
  return { documents: [doc], active: doc.id };
}
/** Recovery never pretends a disconnected file is saved to disk. */
export function decodeSession(raw: string, keepConnections = false): Session {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object' || !('documents' in value) || !Array.isArray(value.documents))
    throw new Error('Invalid recovery data');
  const documents: Document[] = value.documents.map((item: unknown) => {
    if (
      !item ||
      typeof item !== 'object' ||
      !('id' in item) ||
      typeof item.id !== 'string' ||
      !('name' in item) ||
      typeof item.name !== 'string' ||
      !('text' in item) ||
      typeof item.text !== 'string'
    )
      throw new Error('Invalid recovered document');
    if (
      keepConnections &&
      'entry' in item &&
      item.entry &&
      typeof item.entry === 'object' &&
      'id' in item.entry &&
      typeof item.entry.id === 'string' &&
      'name' in item.entry &&
      typeof item.entry.name === 'string' &&
      'path' in item.entry &&
      typeof item.entry.path === 'string' &&
      'savedText' in item &&
      typeof item.savedText === 'string'
    ) {
      return {
        id: item.id,
        name: item.name,
        text: item.text,
        savedText: item.savedText,
        entry: { id: item.entry.id, name: item.entry.name, path: item.entry.path },
      };
    }
    return { id: item.id, name: item.name, text: item.text, savedText: '' };
  });
  if (!documents.length || new Set(documents.map((d) => d.id)).size !== documents.length)
    throw new Error('Invalid recovery tabs');
  const active =
    'active' in value && typeof value.active === 'string' && documents.some((d) => d.id === value.active)
      ? value.active
      : documents[0]!.id;
  return { documents, active };
}
export function encodeSession(session: Session): string {
  return JSON.stringify({
    documents: session.documents.map(({ id, name, text, savedText, entry }) => ({ id, name, text, savedText, entry })),
    active: session.active,
  });
}
/** Apply a save acknowledgement to its original tab, retaining edits made during IO. */
export function acknowledge(session: Session, id: string, snapshot: string, entry: FileEntry): Session {
  return {
    ...session,
    documents: session.documents.map((doc) =>
      doc.id === id ? { ...doc, entry, name: entry.name, savedText: snapshot } : doc,
    ),
  };
}
export function metadata(text: string): { yaml: string; end: number } | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  return match ? { yaml: match[1]!, end: match[0].length } : null;
}
export function withMetadata(text: string, yaml: string): string {
  const body = text.slice(metadata(text)?.end ?? 0);
  return yaml.trim() ? `---\n${yaml.replace(/\r\n/g, '\n').trim()}\n---\n${body}` : body;
}
