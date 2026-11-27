// A small bounded string-keyed cache with LRU-ish eviction, shared by the
// markdown surfaces' per-source memoization (the Visual/Rich block-render cache
// in visual-shared.ts and the code-fence highlight cache in code-highlight.ts).
// Extracted to its own module so both can import it without an import cycle
// (code-highlight ← rendered-content ← visual-shared would otherwise loop).

/**
 * A small bounded string-keyed cache with LRU-ish eviction. Modes re-derive a
 * per-source value (a rendered block, a highlighted fence) repeatedly as the
 * viewport or active block churns, so an unbounded `Map` would retain every
 * intermediate string of a long session. `get` refreshes an entry's recency
 * (delete + re-insert — `Map` iterates in insertion order); `set` evicts the
 * oldest entry once the cap is exceeded, keeping memory flat.
 */
export class BoundedCache<V> {
  private readonly map = new Map<string, V>();

  constructor(private readonly cap: number) {}

  get(key: string): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key: string, value: V): void {
    this.map.delete(key); // re-set refreshes recency instead of duplicating
    this.map.set(key, value);
    if (this.map.size > this.cap) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }

  get size(): number {
    return this.map.size;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }
}
