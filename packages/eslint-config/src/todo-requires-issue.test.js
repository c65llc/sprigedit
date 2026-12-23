import { RuleTester } from 'eslint';
import { describe, it } from 'vitest';
import { todoRequiresIssue } from './todo-requires-issue.js';

const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
});

describe('sprigedit/todo-requires-issue', () => {
  it('passes compliant markers and rejects bare ones', () => {
    ruleTester.run('todo-requires-issue', todoRequiresIssue, {
      valid: [
        // Compliant: marker followed by an issue reference.
        { code: '// TODO(#42): wire this up' },
        { code: '// FIXME(#1234) flaky' },
        { code: '/* TODO(#7) block comment */' },
        // Tolerated whitespace before the reference.
        { code: '// TODO (#42): spaced' },
        // No marker at all.
        { code: '// just a normal comment' },
        { code: 'const x = 1; // explains why' },
        // Substring of another word must not trip the \\b word boundary.
        { code: '// METODO is not a marker' },
        // The word as part of a file path / identifier is not a marker: it is
        // followed by `.` or more letters, not a marker delimiter.
        { code: '// see Drafts/notes/todo.md for an example' },
        { code: '// todoList holds the pending items' },
        { code: '/* a multi-line\n * Drafts/notes/todo.md path\n * second line */' },
        // The word mid-prose is not a marker — it does not lead the comment line.
        { code: '// the row reads as a todo item either way' },
        { code: '/* shows a GFM task list as a real interactive todo list */' },
        { code: '// handle the fixme later — not a leading marker' },
        // Markers are matched case-sensitively (uppercase by convention), so a
        // leading lowercase word is prose, not a marker.
        { code: '// todo: this reads as prose, not a marker' },
        { code: '// fixme some lowercase note' },
      ],
      invalid: [
        {
          code: '// TODO wire this up',
          errors: [{ messageId: 'missingIssue', data: { term: 'TODO' } }],
        },
        {
          code: '// TODO: no issue',
          errors: [{ messageId: 'missingIssue' }],
        },
        {
          code: '// FIXME flaky test',
          errors: [{ messageId: 'missingIssue', data: { term: 'FIXME' } }],
        },
        {
          code: '/* TODO block with no ref */',
          errors: [{ messageId: 'missingIssue' }],
        },
        {
          // A bogus non-issue parenthetical does not satisfy the requirement.
          code: '// TODO(later)',
          errors: [{ messageId: 'missingIssue' }],
        },
        {
          // A leading marker on a continuation line of a block comment.
          code: '/* first line\n * TODO ship this\n */',
          errors: [{ messageId: 'missingIssue' }],
        },
      ],
    });
  });

  it('honours a custom terms list', () => {
    ruleTester.run('todo-requires-issue (custom terms)', todoRequiresIssue, {
      valid: [
        // FIXME is no longer policed when terms is overridden to just TODO.
        { code: '// FIXME no ref needed here', options: [{ terms: ['TODO'] }] },
      ],
      invalid: [
        {
          code: '// HACK(no ref)',
          options: [{ terms: ['HACK'] }],
          errors: [{ messageId: 'missingIssue', data: { term: 'HACK' } }],
        },
      ],
    });
  });
});
