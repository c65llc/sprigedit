// The Document inspector's Metadata pane (design 014 · 1) — the frontmatter
// tool.
//
// Frontmatter is the only part of a markdown document that is not prose: a
// typed mapping that happens to live in the file's first lines. Rendering it
// better was never the answer, so it gets an INSTRUMENT rather than a
// treatment, and the instrument lives in the rail — adjacent, never in the way,
// and expanding without moving a single line of prose.
//
// ## The round-trip contract (ADR 0014)
//
// The tool may rewrite **the value span of the line you edited, and nothing
// else**. Preserved byte-for-byte: key order, indentation, quoting style,
// flow-vs-block sequence form, hand-wrapped lines, comments, blank lines inside
// the block, and the fence characters themselves. A value the reader cannot
// represent is never re-serialised — it is shown and left alone.
//
// That contract is why every edit here is expressed as a single splice over one
// `valueRange` rather than as "serialise the mapping back out".

import { useState, type JSX } from 'react';
import { EditorIcon } from './icon';
import './document-inspector.css';

/** How much of a typed editor a value can carry — the core's mirror. */
export type InspectorValueKind = 'sequence' | 'boolean' | 'date' | 'null' | 'text' | 'opaque';

/** One frontmatter key, as the core reports it (CM UTF-16 offsets). */
export interface InspectorEntry {
  readonly key: string;
  /** The span an edit may rewrite — everything after the colon on that line. */
  readonly valueStart: number;
  readonly valueEnd: number;
  readonly value: string;
  readonly kind: InspectorValueKind;
  /** Items of a flow sequence, with the author's own text kept. */
  readonly items: readonly string[];
}

export interface DocumentInspectorProps {
  /** The document's keys in FILE order, or `null` when it has no frontmatter. */
  readonly entries: readonly InspectorEntry[] | null;
  /** Replace one value span. The only write this surface ever makes. */
  readonly onSetValue: (start: number, end: number, value: string) => void;
  /** Write a fresh `---`/`---` pair with one key at the top of the document. */
  readonly onAddFrontmatter: (key: string) => void;
  /** Add one key immediately above the closing fence. */
  readonly onAddKey: (key: string) => void;
  /** Delete the whole block, fences included, as ONE undoable edit. */
  readonly onRemoveFrontmatter: () => void;
  /** Show this key's line in Source mode — the honest exit for an opaque value. */
  readonly onEditInSource: (offset: number) => void;
}

/**
 * The empty state. Most documents have no frontmatter, and the design's
 * resolution of "always visible lies · never visible hides" is to split the two
 * jobs: the reading column shows NOTHING, and the rail — whose whole purpose is
 * describing the document — says so plainly and offers the one action.
 */
/**
 * The hover glyph (027 · slice 3 · 4) — from Daylight's own 16×16 set, never a
 * unicode character standing in for an icon.
 *
 * It is decoration, not the affordance: the input beside it is already named
 * and already reachable, and the RESTING cue that a value is editable is the
 * dashed baseline, which a touch reader can see and this glyph is not. So it is
 * `aria-hidden` and takes no pointer events.
 */
function Pencil(): JSX.Element {
  return (
    <span className="au-inspector__pencil" aria-hidden="true">
      <EditorIcon name="pencil" size={12} />
    </span>
  );
}

function NoMetadata({ onAdd }: { readonly onAdd: () => void }): JSX.Element {
  return (
    <div className="au-inspector__empty">
      <p className="au-inspector__empty-line">This document has no frontmatter — it is prose all the way down.</p>
      <button type="button" className="au-inspector__add" onClick={onAdd}>
        + Add frontmatter
      </button>
      <span className="au-inspector__hint">Insert ▸ Frontmatter</span>
    </div>
  );
}

/** A tag list as chips. The author's own text is kept on each chip; adding or
 *  removing one rewrites the whole flow sequence, which is the smallest edit
 *  that stays valid YAML. */
function Chips({
  entry,
  onSetValue,
}: {
  readonly entry: InspectorEntry;
  readonly onSetValue: DocumentInspectorProps['onSetValue'];
}): JSX.Element {
  const [adding, setAdding] = useState('');
  const write = (items: readonly string[]): void =>
    onSetValue(entry.valueStart, entry.valueEnd, `[${items.join(', ')}]`);
  return (
    <span className="au-inspector__chips">
      {entry.items.map((item, i) => (
        <button
          key={`${item}:${String(i)}`}
          type="button"
          className="au-inspector__chip"
          title={`Remove ${item}`}
          onClick={() => write(entry.items.filter((_, j) => j !== i))}
        >
          {item}
        </button>
      ))}
      <input
        className="au-inspector__chip-add"
        aria-label={`Add to ${entry.key}`}
        placeholder="+"
        value={adding}
        onChange={(e) => setAdding(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || adding.trim() === '') return;
          write([...entry.items, adding.trim()]);
          setAdding('');
        }}
      />
    </span>
  );
}

/** One row. The kind decides the control; `opaque` decides there isn't one. */
function Row({
  entry,
  onSetValue,
  onEditInSource,
}: {
  readonly entry: InspectorEntry;
  readonly onSetValue: DocumentInspectorProps['onSetValue'];
  readonly onEditInSource: DocumentInspectorProps['onEditInSource'];
}): JSX.Element {
  const set = (value: string): void => onSetValue(entry.valueStart, entry.valueEnd, value);
  return (
    <div className="au-inspector__row" data-kind={entry.kind}>
      <span className="au-inspector__key">
        {entry.key}
        {entry.kind === 'opaque' && <span className="au-inspector__kindtag">mapping</span>}
      </span>
      {entry.kind === 'sequence' && <Chips entry={entry} onSetValue={onSetValue} />}
      {entry.kind === 'boolean' && (
        <label className="au-inspector__switch">
          <input
            type="checkbox"
            checked={entry.value.trim() === 'true'}
            onChange={(e) => set(e.target.checked ? 'true' : 'false')}
          />
          <span className="au-inspector__switch-value">{entry.value.trim()}</span>
        </label>
      )}
      {entry.kind === 'date' && (
        <>
          <input
            className="au-inspector__value au-inspector__value--mono"
            type="date"
            aria-label={entry.key}
            value={entry.value.trim()}
            onChange={(e) => set(e.target.value)}
          />
          <Pencil />
        </>
      )}
      {(entry.kind === 'text' || entry.kind === 'null') && (
        <>
          <input
            className="au-inspector__value"
            aria-label={entry.key}
            placeholder={entry.kind === 'null' ? 'empty' : undefined}
            defaultValue={entry.value}
            onBlur={(e) => {
              if (e.target.value !== entry.value) set(e.target.value);
            }}
          />
          <Pencil />
        </>
      )}
      {/* An opaque value — a nested mapping, an anchor, a block scalar. Shown
          exactly as the file has it, in mono, and never re-serialised. It is
          not HIDDEN: a document you cannot fully see in the inspector is worse
          than one field you must edit as text. */}
      {entry.kind === 'opaque' && (
        <>
          <span className="au-inspector__opaque">{entry.value.trim() === '' ? '…' : entry.value.trim()}</span>
          <button type="button" className="au-inspector__source" onClick={() => onEditInSource(entry.valueStart)}>
            Edit in Source →
          </button>
        </>
      )}
    </div>
  );
}

/** The Metadata pane. */
export function DocumentInspector({
  entries,
  onSetValue,
  onAddFrontmatter,
  onAddKey,
  onRemoveFrontmatter,
  onEditInSource,
}: DocumentInspectorProps): JSX.Element {
  const [newKey, setNewKey] = useState('');
  const [naming, setNaming] = useState(false);

  if (entries === null) {
    return <NoMetadata onAdd={() => onAddFrontmatter('title')} />;
  }

  const commitKey = (): void => {
    const key = newKey.trim();
    // Nothing is written to the file until the key has a name.
    if (key !== '') onAddKey(key);
    setNewKey('');
    setNaming(false);
  };

  return (
    <div className="au-inspector">
      <div className="au-inspector__rows">
        {entries.map((entry) => (
          <Row key={entry.key} entry={entry} onSetValue={onSetValue} onEditInSource={onEditInSource} />
        ))}
        {naming && (
          <div className="au-inspector__row" data-kind="new">
            <input
              className="au-inspector__key-input"
              aria-label="Name this key"
              placeholder="name this key"
              autoFocus
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              onBlur={commitKey}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitKey();
                if (e.key === 'Escape') {
                  setNewKey('');
                  setNaming(false);
                }
              }}
            />
          </div>
        )}
        {/* Removal sits with the ROWS it removes, not in the foot (027 · slice
            3 · 4). The pane has exactly one action, and a foot holding two
            commands under a hairline has to be read — it reads as the head of
            whatever is stacked below it. This keeps the capability and takes
            it out of the one place the box reserves for `+ Add key`; it
            reddens on hover rather than resting in --danger, which is the
            pane's own removal rule. */}
        <button
          type="button"
          className="au-inspector__remove"
          title="Remove all keys and both fences"
          onClick={onRemoveFrontmatter}
        >
          Remove all keys
        </button>
      </div>
      <div className="au-inspector__foot">
        <button type="button" className="au-inspector__add" onClick={() => setNaming(true)}>
          + Add key
        </button>
      </div>
    </div>
  );
}
