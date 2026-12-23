# Dependency patches

## @codemirror/view 6.43.15 — virtual-gap precedence (#2934/#2759)

A long soft-wrapped paragraph can join many source lines through replacement
widgets. When CodeMirror's virtual line gap begins at one of those replacements,
the higher-priority widget can suppress the gap's spacer. The measured height
then collapses, the next measurement renders the full paragraph, and layout
oscillates until CodeMirror reports `Viewport failed to stabilize`.

This patch places line-gap decorations before application decorations and keeps
the dynamic-decoration map aligned with that order. Both published ESM and
CommonJS entry points are patched. The root `package.json` and the lockfile pin
the patch to the tested dependency version.

On upgrade, check whether upstream retains virtual gaps when they start at an
application replacement. Remove this patch only after a long reflowed paragraph
(about 10,000 source lines in Visual mode) scrolls, edits at both ends, undoes
and switches to Source without a stabilization warning. Upstream publication
is still owed; no upstream fix is claimed here.
