// Document outline extraction (#2088): the heading list the wide-viewport
// right rail renders. A fence-aware ATX scan over the raw markdown — pure,
// synchronous, no core call — because the outline re-derives on the host's
// settle cadence, not per keystroke, and headings are a line-level grammar.
//
// Offsets are UTF-16 code units from the document start (CM6's native unit),
// pointing at the heading line's first character — the scroll target.

/**
 * **What an outline row IS** (design 024 · 1a, #2393) — a heading, or one of the
 * three blocks that are not prose. The phones have had both since 024; the
 * desktops had headings and a list, which is the asymmetry #2393 closes.
 *
 * A block is in the outline because "where is the table" is a navigation
 * question a reader asks of a long document, and a list of headings cannot
 * answer it.
 */
export type OutlineKind = 'heading' | 'fence' | 'table' | 'math';

/** One outline row: its kind, its level, its display text, and its offset. */
export interface OutlineEntry {
  /** 1–6 (`#`–`######`) for a heading; 0 for a block. */
  readonly level: number;
  /**
   * What the row says — a heading's own text, or a block's name (`fence · rust`,
   * `table · 4 × 3`, `display maths`). A block gets a name at all because "a
   * block" is not something a reader can navigate by.
   */
  readonly text: string;
  /** UTF-16 offset of the row's line start in the source. */
  readonly offset: number;
  /**
   * Absent means a heading. {@link extractOutline} only ever emits headings —
   * blocks come from the CORE's segmentation, which this pure scan has no
   * access to, so a host that can reach the core builds the richer list and
   * hands it to the rail (Sprig Edit's `documentOutline`).
   */
  readonly kind?: OutlineKind;
}

/**
 * A whitespace-run word count — the outline footer's reading estimate, and the
 * same rule Android's `wordCount` applies. It is an estimate shown beside "you
 * are N% through", not a statistic: precision would not make it a better answer
 * to "how much of this is left".
 */
export const outlineWordCount = (source: string): number => {
  let count = 0;
  let inWord = false;
  for (const character of source) {
    if (/\s/u.test(character)) {
      inWord = false;
    } else if (!inWord) {
      inWord = true;
      count += 1;
    }
  }
  return count;
};

const ATX = /^(#{1,6})\s+(.*?)\s*(?:#+\s*)?$/;
const FENCE = /^(`{3,}|~{3,})/;
/** CommonMark §4.3: a pure `=` (H1) or `-` (H2) run, at most three spaces in. */
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;
/** The core's `heading_level`: `#`–`######` then a space or the end of line. */
const ATX_MARKER = /^#{1,6}(?:\s|$)/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
/** The core's `rule_or_setext`: a thematic break, or an underline-shaped run. */
const RULE_OR_SETEXT = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|=+[ \t]*|-+[ \t]*)$/;

/**
 * Whether `line` is prose an underline beneath it can turn into a heading —
 * the core's `heading_style::setext_text_line`: non-blank and not itself a
 * block opener, so `---\n---` stays two rules and `- item\n---` a rule.
 */
const isSetextTextLine = (line: string): boolean => {
  const lead = line.trimStart();
  return (
    lead !== '' &&
    !ATX_MARKER.test(line) &&
    !LIST_ITEM.test(line) &&
    !lead.startsWith('>') &&
    !FENCE.test(lead) &&
    !RULE_OR_SETEXT.test(line)
  );
};

/**
 * Extract the headings from `source`, skipping fenced code blocks (a
 * `# comment` inside a fence is not a heading). Both spellings (036 · R19):
 * an ATX line, and a setext `Title\n===` / `Sub\n---` — listed at the TEXT
 * line's offset, at level 1 / 2, as the core's segmenter reads them.
 */
export function extractOutline(source: string): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  let offset = 0;
  let fence: string | null = null;
  /** The previous line outside any fence, for the underline that may follow it. */
  let previous: { readonly line: string; readonly offset: number } | null = null;
  for (const line of source.split('\n')) {
    const fenceMatch = FENCE.exec(line.trimStart());
    const marker = fenceMatch?.[1] ?? '';
    if (marker !== '') {
      if (fence === null) {
        fence = marker;
      } else if (marker.charAt(0) === fence.charAt(0) && marker.length >= fence.length) {
        // CommonMark: the closer must be at least as long as the opener.
        fence = null;
      }
      previous = null;
    } else if (fence === null) {
      const underline = SETEXT_UNDERLINE.exec(line)?.[1] ?? '';
      if (underline !== '' && previous !== null && isSetextTextLine(previous.line)) {
        entries.push({
          level: underline.charAt(0) === '=' ? 1 : 2,
          text: previous.line.trim(),
          offset: previous.offset,
        });
        previous = null;
      } else {
        const m = ATX.exec(line);
        const hashes = m?.[1] ?? '';
        const text = m?.[2] ?? '';
        if (hashes !== '' && text !== '') {
          entries.push({ level: hashes.length, text, offset });
        }
        previous = { line, offset };
      }
    }
    offset += line.length + 1; // the split-off '\n'
  }
  return entries;
}
