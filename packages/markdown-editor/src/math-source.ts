// Reading the TeX out of a display-math block, in either spelling.
//
// The core recognises `$$…$$` and ```` ```math ```` as one affordance and hands
// the surface the block SOURCE unchanged — deliberately, because ADR 0014 says
// each spelling is preserved as written: a `$$` pair stays a `$$` pair and a
// fence stays a fence. So the delimiters are stripped here, for rendering only,
// and never written back.

/** The lines of `source` with its opening and closing delimiters removed. */
export const mathBlockBody = (source: string): string => {
  const lines = source.split('\n');
  if (lines.length < 2) return source.trim();
  const first = lines[0]?.trim() ?? '';
  const last = lines[lines.length - 1]?.trim() ?? '';
  const opensDollars = first === '$$';
  const opensFence = first.startsWith('```') || first.startsWith('~~~');
  if (!opensDollars && !opensFence) return source.trim();
  // A closing delimiter is optional in a block still being typed; dropping the
  // last line unconditionally would eat a formula's final row.
  const closes = opensDollars ? last === '$$' : last.startsWith('```') || last.startsWith('~~~');
  return lines
    .slice(1, closes ? -1 : undefined)
    .join('\n')
    .trim();
};
