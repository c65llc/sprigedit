// Platform shortcut-label formatting is ordinary string derivation. Keep it
// independent of CodeMirror so menus and mode controls do not pull the editor
// runtime into the initial application chunk.

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iP(hone|[oa]d)/.test(navigator.platform);

/** Format a CodeMirror-style key name for the current platform. */
export const formatKeyHint = (key: string): string => {
  const parts = key.split('-');
  const base = (parts[parts.length - 1] ?? '').toUpperCase();
  const mods = parts.slice(0, -1);
  if (IS_MAC) {
    const mac = { Mod: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃' } as Record<string, string>;
    return mods.map((modifier) => mac[modifier] ?? modifier).join('') + base;
  }
  return [...mods.map((modifier) => (modifier === 'Mod' ? 'Ctrl' : modifier)), base].join('+');
};
