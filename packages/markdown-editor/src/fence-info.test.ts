// The fence's info string is the fence's LABEL, not a token inside the code
// (design 016 · 5 · 4).
//
// The bug this guards is a collision, not a colour choice: `@lezer/markdown`
// tags both `CodeInfo` and `LinkLabel` as `labelName`, and `codeHighlighter`
// maps `labelName` to `au-hl-func` — the blue it uses for things inside the
// code. So the tests that matter are the two ends of that collision: the info
// string gets the new class, and a link reference's label, which is genuinely a
// label and genuinely wants the link ink, does not.
import { describe, it, expect } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdownEditorExtensions } from './editor-extensions';

const mount = (doc: string): EditorView => {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [markdownEditorExtensions({ sigils: [], mentionSources: [], onChange: () => {} })],
    }),
    parent: document.body,
  });
  // The decoration walks the syntax tree, and in a fresh jsdom view the tree
  // may still be the stub the parser starts from. Force it, then let the
  // plugin rebuild off the settled tree.
  ensureSyntaxTree(view.state, view.state.doc.length, 5_000);
  view.dispatch({ changes: { from: view.state.doc.length, insert: '\n' } });
  return view;
};

const infoLabels = (view: EditorView): string[] =>
  [...view.dom.querySelectorAll('.au-md-fenceinfo')].map((el) => el.textContent ?? '');

describe('the fence info string in Source mode (design 016 · 5 · 4)', () => {
  it('marks the language after an opening fence', () => {
    const view = mount('```swift\nlet greeting = "hello"\n```\n');
    expect(infoLabels(view)).toEqual(['swift']);
    view.destroy();
  });

  it('marks nothing on a bare fence — there is no label to draw', () => {
    const view = mount('```\nplain text\n```\n');
    expect(infoLabels(view)).toEqual([]);
    view.destroy();
  });

  it('leaves a link reference label alone — a label that IS a destination keeps the link ink', () => {
    const view = mount('[ref]: https://example.com\n');
    expect(infoLabels(view)).toEqual([]);
    view.destroy();
  });

  it('marks each fence in a document independently', () => {
    const view = mount('```swift\na\n```\n\ntext\n\n```rust\nb\n```\n');
    expect(infoLabels(view)).toEqual(['swift', 'rust']);
    view.destroy();
  });
});
