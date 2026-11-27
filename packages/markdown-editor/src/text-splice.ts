// Minimal text splice (#2178, 011 session 3): the smallest single-range
// replacement turning `current` into `next`, by common prefix/suffix. The
// parent-driven `value` reconcile dispatches THIS instead of a whole-document
// replace, so a peer pane's (or any consumer's) selection and scroll map
// through CodeMirror's position mapping instead of resetting — the web
// counterpart of the macOS `TextDiff` relay (#2208).

export interface TextSplice {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

/**
 * The minimal single-range splice from `current` to `next`, or `null` when
 * they are equal. Prefix is matched first, then suffix over the remainder —
 * for a typical keystroke relay this degenerates to a 0/1-char change.
 */
export const minimalSplice = (current: string, next: string): TextSplice | null => {
  if (current === next) return null;
  const maxPrefix = Math.min(current.length, next.length);
  let prefix = 0;
  while (prefix < maxPrefix && current.charCodeAt(prefix) === next.charCodeAt(prefix)) prefix++;
  // Don't split a surrogate pair at the prefix boundary.
  if (prefix > 0 && isHighSurrogate(current.charCodeAt(prefix - 1))) prefix--;
  let suffix = 0;
  const maxSuffix = Math.min(current.length, next.length) - prefix;
  while (
    suffix < maxSuffix &&
    current.charCodeAt(current.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)
  )
    suffix++;
  // Don't split a surrogate pair at the suffix boundary either.
  if (suffix > 0 && isLowSurrogate(current.charCodeAt(current.length - suffix))) suffix--;
  return {
    from: prefix,
    to: current.length - suffix,
    insert: next.slice(prefix, next.length - suffix),
  };
};

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;
