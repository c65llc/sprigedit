import { describe, it, expect } from 'vitest';
import { acknowledge, decodeSession, encodeSession, metadata, scratch, withMetadata, type Session } from './session';
import { relativeParts } from './host';

describe('durable document state', () => {
  it('does not discard edits or acknowledge a newer value when a save finishes', () => {
    const doc = scratch('new edit');
    const entry = { id: 'file', name: 'Saved.md', path: 'Saved.md' };
    const session: Session = { documents: [doc], active: doc.id };
    const saved = acknowledge(session, doc.id, 'older snapshot', entry);
    expect(saved.documents[0]?.text).toBe('new edit');
    expect(saved.documents[0]?.savedText).toBe('older snapshot');
    expect(saved.documents[0]?.entry).toEqual(entry);
  });
  it('restores all buffers but never pretends disconnected files are acknowledged', () => {
    const a = scratch('unsaved text');
    const b = scratch('another document');
    a.savedText = a.text;
    const restored = decodeSession(encodeSession({ documents: [a, b], active: b.id }));
    expect(restored.active).toBe(b.id);
    expect(restored.documents.map((d) => d.text)).toEqual(['unsaved text', 'another document']);
    expect(restored.documents.every((d) => d.savedText === '' && !d.entry)).toBe(true);
  });
  it('rejects invalid recovery without silently accepting partial data', () => {
    expect(() => decodeSession('{')).toThrow();
    expect(() => decodeSession('{"documents":[{"id":"1","name":"Note","text":42}]}')).toThrow();
    expect(() => decodeSession('{"documents":[]}')).toThrow();
  });
  it('replaces only frontmatter and preserves the document body', () => {
    const source = '---\r\ntitle: Before\r\n---\r\n# Body\n';
    expect(metadata(source)?.yaml).toBe('title: Before');
    expect(withMetadata(source, 'title: After')).toBe('---\ntitle: After\n---\n# Body\n');
    expect(withMetadata(source, '')).toBe('# Body\n');
  });
});
describe('local resource boundaries', () => {
  it('refuses URLs, absolute and encoded escaping paths', () => {
    for (const path of [
      'https://example.com/image.png',
      '/etc/image.png',
      '../private.png',
      '%2e%2e/private.png',
      'C:\\secret.png',
    ])
      expect(() => relativeParts(path)).toThrow();
    expect(relativeParts('assets/one/../image.png')).toEqual(['assets', 'image.png']);
  });
});
