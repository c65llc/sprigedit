/**
 * ESLint rule: every `TODO`/`FIXME` marker in a comment must reference a GitHub
 * issue in the form `TODO(#42)` / `FIXME(#1234)` (#756).
 *
 * This enforces the CONTRIBUTING.md convention ("Every `TODO`/`FIXME` must reference
 * an issue: `# TODO(#42): description`") in CI rather than leaning on reviewer
 * vigilance. `no-warning-comments` can flag the presence of a term but cannot
 * express "the term unless it is followed by `(#nn)`", so this is a small custom
 * rule that scans every comment token.
 *
 * @type {import('eslint').Rule.RuleModule}
 */
export const todoRequiresIssue = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'require TODO/FIXME markers to reference a GitHub issue, e.g. TODO(#42)',
    },
    schema: [
      {
        type: 'object',
        properties: {
          // The markers to police. Matched CASE-SENSITIVELY at the start of a
          // comment line (so uppercase `TODO`/`FIXME` fire but lowercase prose
          // like "a todo item" does not) — list markers in the casing you intend.
          terms: { type: 'array', items: { type: 'string' }, uniqueItems: true },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      missingIssue:
        '{{ term }} must reference a GitHub issue, e.g. {{ term }}(#42). Open an issue and cite it (see CONTRIBUTING.md).',
    },
  },
  create(context) {
    const options = context.options[0] ?? {};
    const terms = options.terms ?? ['TODO', 'FIXME'];
    if (terms.length === 0) return {};

    // Markers are matched case-SENSITIVELY (uppercase by universal convention).
    // Lowercase "todo"/"fixme" in prose ("the todo title", "read as a todo item")
    // is never a marker, so keying on the uppercase form is what makes this rule
    // quiet on documentation while still catching real markers.
    //
    // A marker is policed only when it leads a comment line — the way the
    // convention is actually written (`// TODO(#42): …`, or a ` * TODO(#42)` line
    // in a block comment), mirroring `no-warning-comments`' default
    // `location: 'start'`. That also keeps it off identifiers (`TODOList`) and
    // file paths. Per line: optional leading whitespace and block-comment ` * `
    // decoration, then the marker, then a marker delimiter (end, whitespace, `:`,
    // or `(`). The trailing negative lookahead makes `TODO(#42)` pass while bare
    // `TODO`, `TODO:`, `TODO foo`, and `TODO(later)` fail.
    const termGroup = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const leadMarker = new RegExp(`^\\s*\\*?\\s*(${termGroup})\\b(?=$|[\\s:(])(?!\\s*\\(#\\d+\\))`);

    const sourceCode = context.sourceCode ?? context.getSourceCode();

    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          // Block comments span multiple lines; check each line's lead.
          for (const line of comment.value.split('\n')) {
            const match = leadMarker.exec(line);
            if (match) {
              context.report({
                loc: comment.loc,
                messageId: 'missingIssue',
                data: { term: match[1].toUpperCase() },
              });
              break;
            }
          }
        }
      },
    };
  },
};
