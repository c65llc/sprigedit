import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Document } from './session';
import type { FileEntry } from './host';
import { Icon } from './icons';

export interface MenuAction {
  id: string;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  separator?: boolean;
  checked?: boolean;
}
export interface MenuGroup {
  label: string;
  actions: MenuAction[];
}

/** Browser menus keep the file/edit/view vocabulary of a desktop window. */
export function MenuBar({ groups, onAction }: { groups: MenuGroup[]; onAction: (id: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const root = useRef<HTMLElement>(null);
  const triggers = useRef(new Map<string, HTMLButtonElement>());
  useLayoutEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLButtonElement>('[role="menu"] button:not(:disabled)')?.focus();
    const outside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(null);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  return (
    <nav
      class="menubar"
      aria-label="Application menu"
      ref={root}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          triggers.current.get(open)?.focus();
          setOpen(null);
        }
        if (open && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          const items = Array.from(
            root.current?.querySelectorAll<HTMLButtonElement>('[role="menu"] button:not(:disabled)') ?? [],
          );
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? items.length - 1
                : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          items[next]?.focus();
        }
      }}
    >
      {groups.map((group) => (
        <div class="menu-group" key={group.label}>
          <button
            class="menu-trigger"
            aria-haspopup="menu"
            aria-expanded={open === group.label}
            ref={(element) => {
              if (element) triggers.current.set(group.label, element);
              else triggers.current.delete(group.label);
            }}
            onClick={() => setOpen(open === group.label ? null : group.label)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                event.stopPropagation();
                if (open === group.label)
                  root.current?.querySelector<HTMLButtonElement>('[role="menu"] button:not(:disabled)')?.focus();
                else setOpen(group.label);
              }
            }}
          >
            {group.label}
          </button>
          {open === group.label && (
            <div class="menu-popup" role="menu" aria-label={group.label}>
              {group.actions.map((action) => (
                <div key={action.id}>
                  {action.separator && <div role="separator" />}
                  <button
                    role="menuitem"
                    aria-label={action.label}
                    disabled={action.disabled}
                    onClick={() => {
                      setOpen(null);
                      triggers.current.get(group.label)?.focus();
                      onAction(action.id);
                    }}
                  >
                    <span class="menu-check" aria-hidden="true">
                      {action.checked ? '✓' : ''}
                    </span>
                    <span>{action.label}</span>
                    {action.shortcut && <kbd aria-hidden="true">{action.shortcut}</kbd>}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </nav>
  );
}

export function Sidebar({
  documents,
  entries,
  recent,
  active,
  canFolder,
  busy,
  onSelect,
  onOpen,
  onNew,
  onFolder,
  onFile,
}: {
  documents: Document[];
  entries: FileEntry[];
  recent: FileEntry[];
  active: string;
  canFolder: boolean;
  busy: boolean;
  onSelect: (id: string) => void;
  onOpen: (entry: FileEntry) => void;
  onNew: () => void;
  onFolder: () => void;
  onFile: () => void;
}) {
  const [view, setView] = useState<'browse' | 'recent'>('browse');
  const [query, setQuery] = useState('');
  const matches = (name: string): boolean => name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const connected = documents.filter((d) => d.entry && matches(d.name));
  const unsaved = documents.filter((d) => !d.entry && matches(d.name));
  const loose = connected.filter((d) => !entries.some((entry) => entry.id === d.entry?.id));
  const docRow = (doc: Document) => (
    <li key={doc.id}>
      <button class={active === doc.id ? 'selected' : ''} onClick={() => onSelect(doc.id)} title={doc.name}>
        <Icon name="document" />
        <span>{doc.name}</span>
        {doc.text !== doc.savedText && (
          <span class="row-dot" aria-label="Unsaved changes">
            •
          </span>
        )}
      </button>
    </li>
  );
  const fileRow = (entry: FileEntry) => (
    <li key={entry.id}>
      <button
        class={documents.find((d) => d.id === active)?.entry?.id === entry.id ? 'selected' : ''}
        onClick={() => onOpen(entry)}
        title={entry.path}
      >
        <Icon name="document" />
        <span>{entry.path}</span>
      </button>
    </li>
  );
  return (
    <>
      <div class="sidebar-search">
        <Icon name="find" />
        <input
          type="search"
          aria-label="Filter files"
          placeholder="Filter files"
          value={query}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
      </div>
      <div class="sidebar-switch" role="group" aria-label="Sidebar view">
        <button aria-pressed={view === 'browse'} onClick={() => setView('browse')}>
          Browse
        </button>
        <button aria-pressed={view === 'recent'} onClick={() => setView('recent')}>
          Recent
        </button>
      </div>
      {view === 'recent' ? (
        <section class="rail-section">
          <h2>Recent files</h2>
          <ul>{recent.filter((entry) => matches(entry.path)).map(fileRow)}</ul>
          {!recent.length && <p class="hint">Files opened this session appear here.</p>}
        </section>
      ) : (
        <>
          {!!connected.length && (
            <details class="rail-section" open>
              <summary>
                <Icon name="chevron" />
                Open documents <span>{connected.length}</span>
              </summary>
              <ul>{connected.map(docRow)}</ul>
            </details>
          )}
          {!!unsaved.length && (
            <details class="rail-section" open>
              <summary>
                <Icon name="chevron" />
                Unsaved <span>{unsaved.length}</span>
              </summary>
              <ul>{unsaved.map(docRow)}</ul>
            </details>
          )}
          <section class="rail-section">
            <div class="rail-heading">
              <h2>Workspace</h2>
              <div class="head-actions">
                <button aria-label="New document" title="New document" onClick={onNew}>
                  <Icon name="compose" />
                </button>
                <button
                  aria-label="Add folder"
                  title={canFolder ? 'Add folder' : 'Folders are unavailable in this browser'}
                  disabled={busy || !canFolder}
                  onClick={onFolder}
                >
                  <Icon name="folder-plus" />
                </button>
              </div>
            </div>
            <ul>{entries.filter((entry) => matches(entry.path)).map(fileRow)}</ul>
            {!entries.length && <p class="hint">Add a folder to keep related files together.</p>}
          </section>
          <section class="rail-section">
            <div class="rail-heading">
              <h2>Files</h2>
              <div class="head-actions">
                <button aria-label="Open file" title="Open file" disabled={busy} onClick={onFile}>
                  <Icon name="new" />
                </button>
              </div>
            </div>
            <ul>{loose.map(docRow)}</ul>
          </section>
        </>
      )}
    </>
  );
}
