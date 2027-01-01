// ADR-0826: a work ledger map as the rows a kept fold holds, read by key, under the changes folded
// since. A process starts from a kept head without reading every record ever made; a lookup costs
// one row, and a list costs its kept index, not the map. Where the rows live is the runtime's.

/** This module decides the order and places a kept fold's rows hold (WORK_LEDGER_FOLD_MODULES). */
export const WORK_LEDGER_LAYERS_MODULE: string = import.meta.url;

/** One key's row at a kept head: its value and its place among the map's keys. */
export interface KeptRow<V> {
  readonly key: string;
  readonly value: V;
  readonly position: number;
}

/** The rows of one ledger map at one kept head. */
export interface KeptMapRows<V> {
  /** How many keys the map held at the head. */
  readonly size: number;
  /** The place the next new key takes; every row's place is below it. */
  readonly nextPosition: number;
  get(key: string): KeptRow<V> | undefined;
  /** Every row, in the order of their places: a whole read of the map. */
  rows(): Iterable<KeptRow<V>>;
  /** The keys of a kept index at the head. */
  members(index: string): readonly string[];
  /** The keys whose value names `target` in a kept link. */
  linked(link: string, target: string): readonly string[];
  /** The keys whose value names a target at or after `from`, in the targets' string order. */
  linkedFrom(link: string, from: string): readonly string[];
  /** The keys that begin with `prefix`. */
  prefixed(prefix: string): readonly string[];
}

/**
 * What a map keeps beside its rows: each index names the keys whose value it holds, and each link
 * names the key a value points to. Both are read without reading the map.
 */
export interface LayerShape<V> {
  readonly indexes: Readonly<Record<string, (value: V) => boolean>>;
  readonly links: Readonly<Record<string, (value: V) => string | null>>;
}

/** A change since the head: a value at its place, or the key's removal. */
export interface LayerChange<V> {
  readonly key: string;
  readonly position: number;
  readonly value: V | null;
  readonly removed: boolean;
}

/** A ledger map that also reads its kept indexes and links without reading every entry. */
export interface IndexedMap<V> extends ReadonlyMap<string, V> {
  /** The entries a kept index holds, in the map's order. */
  indexed(index: string): [string, V][];
  /** The entries whose value names one of `targets` in a kept link, in the map's order. */
  linked(link: string, ...targets: string[]): [string, V][];
  /** The entries whose value names a target at or after `from` in a kept link, in the map's order. */
  linkedFrom(link: string, from: string): [string, V][];
  /** The entries whose key begins with `prefix`, in the map's order. */
  prefixed(prefix: string): [string, V][];
}

const GONE: unique symbol = Symbol("gone");

interface Change<V> {
  readonly value: V | typeof GONE;
  readonly position: number;
  /** Whether the head's rows hold the key, so its removal shadows a row. */
  readonly kept: boolean;
}

/**
 * A map read as the rows at a kept head, or none, under the changes since. It iterates in the order
 * a `Map` folded in memory would: a key keeps its place when its value changes, and a key set again
 * after its removal takes the next place.
 */
export class LayeredMap<V> implements IndexedMap<V> {
  private constructor(
    private readonly shape: LayerShape<V>,
    private readonly base: KeptMapRows<V> | null,
    private readonly live: Map<string, Change<V>>,
    private count: number,
    private next: number,
  ) {}

  /** A map with no rows; every key is a change. */
  static empty<V>(shape: LayerShape<V>): LayeredMap<V> {
    return new LayeredMap(shape, null, new Map(), 0, 0);
  }

  /** A map read from `base`, with no change since. */
  static over<V>(shape: LayerShape<V>, base: KeptMapRows<V>): LayeredMap<V> {
    return new LayeredMap(shape, base, new Map(), base.size, base.nextPosition);
  }

  /** A copy to change apart from this map: it copies the changes since the head, not the rows. */
  derive(): LayeredMap<V> {
    return new LayeredMap(this.shape, this.base, new Map(this.live), this.count, this.next);
  }

  get size(): number {
    return this.count;
  }

  /** The place the next new key takes. */
  get nextPosition(): number {
    return this.next;
  }

  get(key: string): V | undefined {
    const change = this.live.get(key);
    if (change !== undefined) return change.value === GONE ? undefined : change.value;
    return this.base?.get(key)?.value;
  }

  has(key: string): boolean {
    const change = this.live.get(key);
    if (change !== undefined) return change.value !== GONE;
    return this.base?.get(key) !== undefined;
  }

  set(key: string, value: V): this {
    const change = this.live.get(key);
    if (change !== undefined && change.value !== GONE) {
      this.live.set(key, { ...change, value });
      return this;
    }
    if (change !== undefined) {
      // Set again after its removal: it goes last, as in a Map.
      this.live.delete(key);
      this.live.set(key, { value, position: this.next++, kept: change.kept });
      this.count += 1;
      return this;
    }
    const row = this.base?.get(key);
    if (row !== undefined) this.live.set(key, { value, position: row.position, kept: true });
    else {
      this.live.set(key, { value, position: this.next++, kept: false });
      this.count += 1;
    }
    return this;
  }

  delete(key: string): boolean {
    const change = this.live.get(key);
    if (change?.value === GONE) return false;
    if (change !== undefined) {
      if (change.kept) this.live.set(key, { ...change, value: GONE });
      else this.live.delete(key);
      this.count -= 1;
      return true;
    }
    const row = this.base?.get(key);
    if (row === undefined) return false;
    this.live.set(key, { value: GONE, position: row.position, kept: true });
    this.count -= 1;
    return true;
  }

  /** Every entry in order. Over rows, this reads every row: a whole read of the map. */
  *entries(): MapIterator<[string, V]> {
    const floor = this.base?.nextPosition ?? 0;
    if (this.base !== null)
      for (const row of this.base.rows()) {
        const change = this.live.get(row.key);
        if (change === undefined) yield [row.key, row.value];
        else if (change.value !== GONE && change.position === row.position)
          yield [row.key, change.value];
      }
    // Keys new since the head, and keys set again after their removal, in the order they were set.
    for (const [key, change] of this.live)
      if (change.value !== GONE && change.position >= floor) yield [key, change.value];
    return undefined;
  }

  *keys(): MapIterator<string> {
    for (const [key] of this.entries()) yield key;
    return undefined;
  }

  *values(): MapIterator<V> {
    for (const [, value] of this.entries()) yield value;
    return undefined;
  }

  [Symbol.iterator](): MapIterator<[string, V]> {
    return this.entries();
  }

  forEach(each: (value: V, key: string, map: ReadonlyMap<string, V>) => void): void {
    for (const [key, value] of this.entries()) each(value, key, this);
  }

  /** The entries a kept index holds, in order; it reads the index's members, not the map. */
  indexed(index: string): [string, V][] {
    const holds = this.shape.indexes[index];
    if (holds === undefined) throw new RangeError(`No index ${index}.`);
    const found: KeptRow<V>[] = [];
    for (const key of this.base?.members(index) ?? []) {
      if (this.live.has(key)) continue;
      const row = this.base!.get(key);
      if (row !== undefined) found.push(row);
    }
    return this.withChanges(found, holds);
  }

  /**
   * The entries whose value names one of `targets` in a kept link, in order; it reads no other
   * row.
   */
  linked(link: string, ...targets: string[]): [string, V][] {
    const wanted = new Set(targets);
    return this.linkedWhere(
      link,
      (target) => wanted.has(target),
      [...wanted].flatMap((target) => this.base?.linked(link, target) ?? []),
    );
  }

  /**
   * The entries whose value names a target at or after `from` in a kept link, in order; it reads
   * the rows that link names there and no other row.
   */
  linkedFrom(link: string, from: string): [string, V][] {
    return this.linkedWhere(
      link,
      (target) => target >= from,
      this.base?.linkedFrom(link, from) ?? [],
    );
  }

  /** The entries whose key begins with `prefix`, in order; it reads the rows of those keys only. */
  prefixed(prefix: string): [string, V][] {
    const found: KeptRow<V>[] = [];
    for (const key of this.base?.prefixed(prefix) ?? []) {
      if (this.live.has(key)) continue;
      const row = this.base!.get(key);
      if (row !== undefined) found.push(row);
    }
    return this.withChanges(found, (_value, key) => key.startsWith(prefix));
  }

  private linkedWhere(
    link: string,
    wanted: (target: string) => boolean,
    keptKeys: readonly string[],
  ): [string, V][] {
    const names = this.shape.links[link];
    if (names === undefined) throw new RangeError(`No link ${link}.`);
    const named = (value: V): boolean => {
      const target = names(value);
      return target !== null && wanted(target);
    };
    const found: KeptRow<V>[] = [];
    const seen = new Set<string>();
    // A link stays when its value changes, so each kept key is read again at the head.
    for (const key of keptKeys) {
      if (this.live.has(key) || seen.has(key)) continue;
      seen.add(key);
      const row = this.base!.get(key);
      if (row !== undefined && named(row.value)) found.push(row);
    }
    return this.withChanges(found, named);
  }

  /** The changes since the head, in the order they were first made. */
  *changes(): Iterable<LayerChange<V>> {
    for (const [key, { value, position }] of this.live)
      yield value === GONE
        ? { key, position, value: null, removed: true }
        : { key, position, value, removed: false };
  }

  /** The kept index's keys and each change's link targets, as a keep of this map writes them. */
  keptIndexes(): Record<string, string[]> {
    return Object.fromEntries(
      Object.keys(this.shape.indexes).map((index) => [
        index,
        this.indexed(index).map(([key]) => key),
      ]),
    );
  }

  /** The links of the values changed since the head. */
  *changedLinks(): Iterable<{ link: string; target: string; key: string }> {
    for (const [key, { value }] of this.live) {
      if (value === GONE) continue;
      for (const [link, names] of Object.entries(this.shape.links)) {
        const target = names(value);
        if (target !== null) yield { link, target, key };
      }
    }
  }

  private withChanges(
    found: KeptRow<V>[],
    holds: (value: V, key: string) => boolean,
  ): [string, V][] {
    for (const [key, { value, position }] of this.live)
      if (value !== GONE && holds(value, key)) found.push({ key, value, position });
    return found.toSorted((a, b) => a.position - b.position).map(({ key, value }) => [key, value]);
  }
}

const NO_SHAPE: LayerShape<true> = { indexes: {}, links: {} };

/** A set of keys over kept rows, as LayeredMap holds a map. */
export class LayeredSet implements ReadonlySet<string> {
  private constructor(private readonly map: LayeredMap<true>) {}

  static empty(): LayeredSet {
    return new LayeredSet(LayeredMap.empty(NO_SHAPE));
  }

  static over(base: KeptMapRows<true>): LayeredSet {
    return new LayeredSet(LayeredMap.over(NO_SHAPE, base));
  }

  derive(): LayeredSet {
    return new LayeredSet(this.map.derive());
  }

  get size(): number {
    return this.map.size;
  }

  get nextPosition(): number {
    return this.map.nextPosition;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  add(key: string): this {
    if (!this.map.has(key)) this.map.set(key, true);
    return this;
  }

  delete(key: string): boolean {
    return this.map.delete(key);
  }

  keys(): SetIterator<string> {
    return this.map.keys();
  }

  values(): SetIterator<string> {
    return this.map.keys();
  }

  *entries(): SetIterator<[string, string]> {
    for (const key of this.map.keys()) yield [key, key];
    return undefined;
  }

  [Symbol.iterator](): SetIterator<string> {
    return this.map.keys();
  }

  forEach(each: (value: string, key: string, set: ReadonlySet<string>) => void): void {
    for (const key of this.map.keys()) each(key, key, this);
  }

  changes(): Iterable<LayerChange<true>> {
    return this.map.changes();
  }
}

/**
 * A copy of `map` to change in a fold. A ledger's own maps copy only their changes since the head;
 * a map made elsewhere, as a test's, is copied whole once.
 */
export function derivedMap<V>(map: ReadonlyMap<string, V>, shape: LayerShape<V>): LayeredMap<V> {
  if (map instanceof LayeredMap) return (map as LayeredMap<V>).derive();
  const copy = LayeredMap.empty(shape);
  for (const [key, value] of map) copy.set(key, value);
  return copy;
}

/** A copy of `set` to change in a fold, as derivedMap copies a map. */
export function derivedSet(set: ReadonlySet<string>): LayeredSet {
  if (set instanceof LayeredSet) return set.derive();
  const copy = LayeredSet.empty();
  for (const key of set) copy.add(key);
  return copy;
}
