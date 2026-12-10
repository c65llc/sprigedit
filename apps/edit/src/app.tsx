import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { MarkdownEditor, type MarkdownEditorHandle } from '@amicus/markdown-editor-preact';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { host, cancelled, type FileEntry, type OpenedFile } from './host';
import {
  acknowledge,
  decodeSession,
  encodeSession,
  initialSession,
  metadata,
  opened,
  scratch,
  SESSION_KEY,
  withMetadata,
  type Session,
} from './session';
import { headings, images, richMode, toolbar } from './render';
import { Icon } from './icons';

type Panel = 'Outline' | 'Metadata' | 'Info';
function restore(): { session: Session; error: string } {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw) return { session: decodeSession(raw, !host.desktop), error: '' };
    const session = initialSession();
    localStorage.setItem(SESSION_KEY, encodeSession(session));
    return { session, error: '' };
  } catch {
    return {
      session: initialSession(),
      error: 'Recovery data could not be opened. It has been left untouched; export it before making changes.',
    };
  }
}
const startup = restore();
export async function prepareRecovery(): Promise<void> {
  for (const doc of startup.session.documents) {
    if (doc.entry && !(await host.reconnect(doc.entry))) {
      delete doc.entry;
      doc.savedText = '';
    }
  }
}
export function App() {
  const [session, setSession] = useState(startup.session);
  const current = useRef(session);
  const [error, setError] = useState(startup.error);
  const [busy, setBusy] = useState(false);
  const operation = useRef(false);
  const [notice, setNotice] = useState('');
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [panel, setPanel] = useState<Panel>('Outline');
  const [sidebar, setSidebar] = useState(false);
  const [inspector, setInspector] = useState(false);
  const [about, setAbout] = useState(false);
  const aboutDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (about && aboutDialog.current && !aboutDialog.current.open) aboutDialog.current.showModal();
  }, [about]);
  const [mode, setMode] = useState<'rich' | 'source'>('rich');
  const [theme, setTheme] = useState('system');
  const [assets, setAssets] = useState<ReadonlyMap<string, string>>(new Map());
  const handle = useRef<MarkdownEditorHandle>(null);
  const active = session.documents.find((doc) => doc.id === session.active) ?? session.documents[0]!;
  const imageInsert = useMemo(
    () => ({
      getStrategy: () => 'dataURI' as const,
      onError: (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)),
    }),
    [],
  );
  const rich = useMemo(() => richMode(assets), [assets]);
  const outline = useMemo(() => headings(active.text), [active.text]);
  const [yaml, setYaml] = useState('');
  const recoveryBlocked = useRef(!!startup.error);

  const update = (next: Session): void => {
    current.current = next;
    setSession(next);
    if (recoveryBlocked.current) return;
    try {
      localStorage.setItem(SESSION_KEY, encodeSession(next));
    } catch {
      setError('Recovery storage is full or unavailable. Keep this window open and save or download your documents.');
    }
  };
  const run = async (action: () => Promise<void>): Promise<void> => {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (cause) {
      if (!cancelled(cause)) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      operation.current = false;
      setBusy(false);
    }
  };
  const activate = (id: string): void => {
    update({ ...current.current, active: id });
    setSidebar(false);
  };
  const add = (items: OpenedFile[]): void => {
    if (!items.length) return;
    const s = current.current;
    const docs = [...s.documents];
    for (const item of items) {
      const existing = docs.find((d) => d.entry?.id === item.entry.id);
      if (!existing) docs.push(opened(item));
    }
    update({ documents: docs, active: items.at(-1)!.entry.id });
    setSidebar(false);
  };
  const openEntry = (entry: FileEntry): void => {
    const existing = current.current.documents.find((d) => d.entry?.id === entry.id);
    if (existing) {
      activate(existing.id);
      return;
    }
    void run(async () => {
      add([{ entry, text: await host.read(entry) }]);
    });
  };
  const save = (as = false): void => {
    const doc = current.current.documents.find((d) => d.id === current.current.active)!;
    const snapshot = doc.text;
    void run(async () => {
      const entry =
        !as && doc.entry ? await host.write(doc.entry, snapshot, doc.savedText) : await host.saveAs(doc.name, snapshot);
      if (entry) update(acknowledge(current.current, doc.id, snapshot, entry));
      else if (!host.desktop) setNotice('Download requested. Confirm it completed; your recovery copy is retained.');
    });
  };
  const confirm = (message: string): Promise<boolean> =>
    host.desktop ? invoke('confirm_action', { message }) : Promise.resolve(window.confirm(message));
  const close = async (id: string): Promise<void> => {
    const s = current.current;
    const doc = s.documents.find((d) => d.id === id)!;
    if (doc.text !== doc.savedText && !(await confirm(`Close ${doc.name} and discard its unsaved edits?`))) return;
    let docs = s.documents.filter((d) => d.id !== id);
    if (!docs.length) docs = [scratch()];
    update({ documents: docs, active: s.active === id ? docs[0]!.id : s.active });
  };
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent): void => {
      if (current.current.documents.some((d) => d.text !== d.savedText)) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', guard);
    let disposed = false;
    let unlisten: (() => void) | undefined;
    if (isTauri())
      void import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
        const off = await getCurrentWindow().onCloseRequested(async (event) => {
          if (current.current.documents.some((d) => d.text !== d.savedText)) {
            event.preventDefault();
            if (await confirm('Quit Sprig Edit? Unsaved documents will be recovered next time.'))
              await getCurrentWindow().destroy();
          }
        });
        if (disposed) off();
        else unlisten = off;
      });
    return () => {
      disposed = true;
      window.removeEventListener('beforeunload', guard);
      unlisten?.();
    };
  }, []);
  useEffect(() => {
    if (!host.desktop) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/event').then(async ({ listen }) => {
      const off = await listen<string>('menu-action', ({ payload }) => {
        if (payload === 'new') {
          const doc = scratch();
          update({ documents: [...current.current.documents, doc], active: doc.id });
        }
        if (payload === 'open') void run(async () => add(await host.open()));
        if (payload === 'folder')
          void run(async () => {
            setFiles(await host.folder());
            setSidebar(true);
          });
        if (payload === 'save' || payload === 'save-as') save(payload === 'save-as');
      });
      if (disposed) off();
      else unlisten = off;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  useEffect(() => {
    const keyboard = (event: KeyboardEvent): void => {
      if (host.desktop || !(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() === 's') {
        event.preventDefault();
        save(event.shiftKey);
      }
      if (event.key.toLowerCase() === 'o') {
        event.preventDefault();
        void run(async () => add(await host.open()));
      }
    };
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  });
  useEffect(() => {
    if (!host.desktop) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const receive = async (): Promise<void> => {
      add(await invoke<OpenedFile[]>('launch_files'));
    };
    void import('@tauri-apps/api/event').then(async ({ listen }) => {
      const off = await listen('files-opened', () => {
        void run(receive);
      });
      if (disposed) {
        off();
        return;
      }
      unlisten = off;
      await run(receive);
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  useEffect(() => {
    const follow = (event: MouseEvent): void => {
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!link) return;
      const href = link.getAttribute('href') ?? '';
      if (href.startsWith('#')) return;
      event.preventDefault();
      if (!/^https?:|^mailto:/i.test(href)) {
        setNotice('Open local Markdown links from the folder rail.');
        return;
      }
      if (host.desktop)
        void run(async () => {
          await invoke('open_external', { url: href });
        });
      else window.open(href, '_blank', 'noopener,noreferrer');
    };
    document.addEventListener('click', follow);
    return () => document.removeEventListener('click', follow);
  }, []);
  useEffect(() => {
    document.title = `${active.name}${active.text !== active.savedText ? ' •' : ''} — Sprig Edit`;
  }, [active]);
  useEffect(() => {
    setYaml(metadata(active.text)?.yaml ?? '');
  }, [active.id, active.text]);
  useEffect(() => {
    let stopped = false;
    const entry = active.entry;
    if (!entry) {
      setAssets(new Map());
      return;
    }
    void Promise.all(
      images(active.text).map(async (src) => {
        try {
          return [src, await host.asset(entry, src)] as const;
        } catch {
          return null;
        }
      }),
    ).then((results) => {
      if (!stopped)
        setAssets((previous) => {
          const next = new Map(results.filter((item) => item !== null));
          return next.size === previous.size && [...next].every(([key, value]) => previous.get(key) === value)
            ? previous
            : next;
        });
    });
    return () => {
      stopped = true;
    };
  }, [active.id, active.entry, active.text]);
  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
  }, [theme]);
  const edit = (text: string): void =>
    update({
      ...current.current,
      documents: current.current.documents.map((d) => (d.id === active.id ? { ...d, text } : d)),
    });
  const words = active.text.trim() ? active.text.trim().split(/\s+/u).length : 0;
  const dirty = active.text !== active.savedText;
  return (
    <div class="workspace">
      <header class="topbar">
        <button class="brand" onClick={() => setAbout(true)}>
          Sprig Edit
        </button>
        <nav aria-label="File actions">
          <button
            onClick={() => {
              const d = scratch();
              update({ documents: [...current.current.documents, d], active: d.id });
            }}
          >
            <Icon name="new" />
            New
          </button>
          <button disabled={busy} onClick={() => void run(async () => add(await host.open()))}>
            <Icon name="open" />
            Open
          </button>
          <button
            disabled={busy || !host.folders}
            title={host.folders ? 'Open a folder' : 'Use Open to import files in this browser'}
            onClick={() =>
              void run(async () => {
                setFiles(await host.folder());
                setSidebar(true);
              })
            }
          >
            <Icon name="folder" />
            Folder
          </button>
          <button disabled={busy} onClick={() => save()}>
            <Icon name="save" />
            {host.desktop ||
            (active.entry && host.canWrite(active.entry)) ||
            typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function'
              ? 'Save'
              : 'Download'}
          </button>
          <button disabled={busy} onClick={() => save(true)} class="save-as">
            Save as
          </button>
        </nav>
        <div class="view-actions">
          <button aria-label="Toggle files" aria-pressed={sidebar} onClick={() => setSidebar(!sidebar)}>
            <Icon name="panel" />
          </button>
          <button aria-label="Toggle inspector" aria-pressed={inspector} onClick={() => setInspector(!inspector)}>
            <Icon name="info" />
          </button>
        </div>
      </header>
      {recoveryBlocked.current && (
        <div class="message" role="alert">
          <span>Existing recovery data is protected.</span>
          <button
            onClick={() => {
              const raw = localStorage.getItem(SESSION_KEY) ?? '';
              const url = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
              const link = document.createElement('a');
              link.href = url;
              link.download = 'sprig-recovery.json';
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 30_000);
            }}
          >
            Export recovery data
          </button>
        </div>
      )}
      {error && (
        <div class="message error" role="alert">
          <span>{error}</span>
          <button onClick={() => setError('')} aria-label="Dismiss error">
            <Icon name="close" />
          </button>
        </div>
      )}
      {notice && (
        <div class="message" role="status">
          {notice}
        </div>
      )}
      <div class={`body ${sidebar ? 'show-files' : ''} ${inspector ? 'show-inspector' : ''}`}>
        <aside class="files" aria-label="Files">
          <h2>Files</h2>
          {files.length ? (
            <ul>
              {files.map((entry) => (
                <li key={entry.id}>
                  <button
                    class={active.entry?.id === entry.id ? 'selected' : ''}
                    onClick={() => openEntry(entry)}
                    title={entry.path}
                  >
                    <Icon name="new" />
                    <span>{entry.path}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <>
              <p class="hint">Open a folder to browse your Markdown files.</p>
              <ul>
                {session.documents.map((d) => (
                  <li key={d.id}>
                    <button class={active.id === d.id ? 'selected' : ''} onClick={() => activate(d.id)}>
                      <Icon name="new" />
                      <span>{d.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </aside>
        <main class="document-pane">
          <div class="tabs" role="tablist" aria-label="Documents">
            {session.documents.map((d) => (
              <div class={`tab ${d.id === active.id ? 'active' : ''}`} key={d.id}>
                <button role="tab" aria-selected={d.id === active.id} onClick={() => activate(d.id)}>
                  {d.name}
                  {d.text !== d.savedText && <span aria-label="Unsaved changes"> •</span>}
                </button>
                <button aria-label={`Close ${d.name}`} onClick={() => void close(d.id)}>
                  <Icon name="close" />
                </button>
              </div>
            ))}
          </div>
          <div class="formatbar">
            <div class="modes" role="group" aria-label="Editor mode">
              <button aria-pressed={mode === 'rich'} onClick={() => setMode('rich')}>
                Visual
              </button>
              <button aria-pressed={mode === 'source'} onClick={() => setMode('source')}>
                Source
              </button>
            </div>
            <div class="format-actions">
              <button aria-label="Bold" onClick={() => handle.current?.format('bold')}>
                <b>B</b>
              </button>
              <button aria-label="Italic" onClick={() => handle.current?.format('italic')}>
                <i>I</i>
              </button>
              <button aria-label="Insert link" onClick={() => handle.current?.format('link')}>
                <Icon name="link" />
              </button>
              <button aria-label="Insert table" onClick={() => handle.current?.insertTable()}>
                <Icon name="table" />
              </button>
              <button onClick={() => handle.current?.find()}>
                <Icon name="find" />
                Find
              </button>
            </div>
          </div>
          <div class={`editor-scroll ed-doc mode-${mode}`}>
            <MarkdownEditor
              key={active.id}
              handleRef={handle}
              value={active.text}
              onChange={edit}
              mode={mode}
              rich={rich}
              toolbar={toolbar}
              imageInsert={imageInsert}
              aria-label="Document"
              onOpenFrontmatter={() => {
                setPanel('Metadata');
                setInspector(true);
              }}
            />
          </div>
        </main>
        <aside class="inspector" aria-label="Inspector">
          <div class="panel-tabs" role="tablist" aria-label="Inspector panels">
            {(['Outline', 'Metadata', 'Info'] as const).map((p) => (
              <button role="tab" aria-selected={p === panel} onClick={() => setPanel(p)} key={p}>
                {p}
              </button>
            ))}
          </div>
          {panel === 'Outline' && (
            <div class="outline">
              {outline.length ? (
                outline.map((h, i) => (
                  <button
                    key={i}
                    style={{ paddingInlineStart: `${16 + (h.level - 1) * 12}px` }}
                    onClick={() => handle.current?.scrollToOffset(h.offset)}
                  >
                    <span class="heading-level">H{h.level}</span>
                    {h.label}
                  </button>
                ))
              ) : (
                <p class="hint">Headings appear here as you write.</p>
              )}
            </div>
          )}
          {panel === 'Metadata' && (
            <div class="panel-content">
              <label for="metadata">Document metadata (YAML)</label>
              <textarea
                id="metadata"
                value={yaml}
                onInput={(e) => setYaml(e.currentTarget.value)}
                placeholder="title: My document"
              />
              <button onClick={() => edit(withMetadata(active.text, yaml))}>Apply metadata</button>
            </div>
          )}
          {panel === 'Info' && (
            <div class="panel-content">
              <h2>{active.name}</h2>
              <dl>
                <dt>Words</dt>
                <dd>{words}</dd>
                <dt>Characters</dt>
                <dd>{active.text.length}</dd>
                <dt>Storage</dt>
                <dd>{active.entry ? active.entry.path : 'Recovery copy on this device'}</dd>
              </dl>
              <label for="theme">Appearance</label>
              <select id="theme" value={theme} onChange={(e) => setTheme(e.currentTarget.value)}>
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
              <button onClick={() => setAbout(true)}>About Sprig Edit</button>
            </div>
          )}
        </aside>
      </div>
      <footer class="statusbar" role="status">
        <span>{busy ? 'Working…' : dirty ? 'Unsaved · recovery copy on this device' : 'Saved to file'}</span>
        <span>{words.toLocaleString()} words</span>
      </footer>
      {about && (
        <dialog class="dialog-backdrop" ref={aboutDialog} onCancel={() => setAbout(false)}>
          <section class="about" role="dialog" aria-modal="true" aria-labelledby="about-title">
            <h1 id="about-title">Sprig Edit</h1>
            <p>A little room to think. Your files, in plain Markdown.</p>
            <p>AGPL-3.0-only · Copyright © 2026 C65 LLC</p>
            <p>Version 0.1.0 · {host.desktop ? 'Desktop' : 'Web'}</p>
            <a
              href={`https://github.com/c65llc/sprigedit/tree/${__SOURCE_REVISION__}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Source {__SOURCE_REVISION__.slice(0, 7)}
            </a>
            <button onClick={() => setAbout(false)}>Close</button>
          </section>
        </dialog>
      )}
    </div>
  );
}
