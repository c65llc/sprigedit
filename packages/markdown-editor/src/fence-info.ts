// The fence's info string, in Source mode (design 016 · 5 · 4).
//
// `swift` in ` ```swift ` used to come out blue, and the audit filed that as a
// macOS gap — the Mac left it on the body ink and the web tinted it, so one of
// them had to adopt the other's answer. Neither should have.
//
// The blue was not a decision. `@lezer/markdown` tags `CodeInfo` (and
// `LinkLabel`) as `labelName`, `codeHighlighter` maps `labelName` to
// `au-hl-func`, and `au-hl-func` is `--link`. In this palette blue is the ink
// for `au-hl-prop` and `au-hl-func` — **things inside the code** — and the info
// string is not inside the code. It is the fence's own label, and design 016 · 1
// already decided what colour that word is: the head band draws `SWIFT` at
// `--ink-faint`. So Source mode says it in the same ink as the delimiter it
// rides on, and takes the weight instead of a hue.
//
// Why a decoration and not one more `HighlightStyle` rule: `CodeInfo` and
// `LinkLabel` share the `labelName` tag, and a link reference's label being
// link-coloured is right. A tag rule cannot tell them apart; a node walk can.
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { RangeSetBuilder } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';

/** The lezer-markdown node holding a fence's info string (` ```swift `). */
const INFO_NODE = 'CodeInfo';

const infoMark = Decoration.mark({ class: 'au-md-fenceinfo' });

/**
 * Mark every `CodeInfo` node in the visible viewport. Viewport-scoped for the
 * same reason `mentionDecorations` is: a keystroke should re-derive the lines
 * on screen, not walk the whole document.
 */
const buildDecorations = (view: EditorView): DecorationSet => {
  const builder = new RangeSetBuilder<Decoration>();
  const tree = syntaxTree(view.state);
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter: (node) => {
        // An empty info string (a bare ` ``` `) has nothing to draw, and a
        // zero-length mark is not a legal range add.
        if (node.name === INFO_NODE && node.to > node.from) builder.add(node.from, node.to, infoMark);
      },
    });
  }
  return builder.finish();
};

/**
 * The fence info string's own class (`.au-md-fenceinfo`), so Source mode can
 * draw it as the fence's label rather than as a token inside the code.
 */
export const fenceInfoDecorations = (): Extension =>
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildDecorations(view);
      }
      update(u: ViewUpdate): void {
        if (u.docChanged || u.viewportChanged) this.decorations = buildDecorations(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  );
