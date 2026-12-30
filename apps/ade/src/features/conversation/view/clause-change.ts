// How the status line's sentence changes, as pure evaluation (ADE motion, "Working status"): which
// clauses keep their place, where a clause that leaves keeps its place while it closes, which words
// each place holds as they cross, and what the separator after each place does. `Clauses.tsx`
// plays the result on the line's one clock, where every place moves and every crossing ends at
// `enter`.
import type { SentencePart } from "../model/line-content";

export interface Item {
  readonly key: string;
  readonly kind: SentencePart["kind"];
  readonly text: string;
  readonly comma: boolean;
}

/** Words in a place while they cross: the words, and the opacity they mount at. */
export interface Layer {
  readonly item: Item;
  readonly mounts: 0 | 1;
}

/** The separator after a place while places move: the opacity it mounts at, and the one it goes to. */
export interface After {
  readonly mounts: 0 | 1;
  readonly to: 0 | 1;
}

/**
 * One place while the sentence changes. It is one clause's, or, where no clause stays, the first
 * clause's of the sentence that goes and then of the one that comes.
 */
export interface Place {
  readonly key: string;
  /** Every words the place has held in this change, in the order they came; none leaves before it ends. */
  readonly layers: readonly Layer[];
  /** The words it goes to, or null while it closes. */
  readonly target: Item | null;
  /** The separator after it, or null where none stands. */
  readonly after: After | null;
  /** The place opens from nothing in this step, as a clause that arrives. */
  readonly opens: boolean;
  /** The place came empty in this change, so nothing it held showed whole. */
  readonly arrived: boolean;
}

export type Phase =
  | {
      readonly kind: "still";
      readonly items: readonly Item[];
      /** When the line showed whole on the clock timers read, or unset where that is when it renders. */
      readonly since?: number;
    }
  | {
      readonly kind: "crossing";
      readonly places: readonly Place[];
      readonly next: readonly Item[];
    };

export const itemsOf = (form: readonly SentencePart[]): Item[] =>
  form.map((part, at) => ({ key: part.key, kind: part.kind, text: part.text, comma: at > 0 }));

export const same = (a: readonly Item[], b: readonly Item[]) =>
  a.length === b.length &&
  a.every((item, at) => {
    const other = b[at];
    return (
      other !== undefined &&
      item.key === other.key &&
      item.text === other.text &&
      item.comma === other.comma
    );
  });

const alike = (a: Item, b: Item) => a.kind === b.kind && a.text === b.text;

/** The new clauses' keys in order, each key that leaves kept after the key it followed. */
export function orderOf(old: readonly string[], next: readonly string[]): string[] {
  const result = [...next];
  old.forEach((key, at) => {
    if (next.includes(key)) return;
    const before = old.slice(0, at).findLast((each) => result.includes(each));
    result.splice(before === undefined ? 0 : result.indexOf(before) + 1, 0, key);
  });
  return result;
}

/**
 * The place each clause of `next` goes to, by the place's key: the one it stood in, or one of its
 * own. Where no clause stays, nothing is left that the rest could slide beside, so the first takes
 * the first place that does not close, and its words cross those there where they are.
 */
function placesFor(
  places: readonly Pick<Place, "key" | "layers" | "target">[],
  next: readonly Item[],
) {
  const held = new Map<string, string>();
  const taken = new Set<string>();
  const give = (item: Item, place: Pick<Place, "key"> | undefined) => {
    if (place === undefined || held.has(item.key) || taken.has(place.key)) return;
    held.set(item.key, place.key);
    taken.add(place.key);
  };
  for (const item of next)
    give(
      item,
      places.find((place) => place.key === item.key),
    );
  for (const item of next)
    give(
      item,
      places.find((place) => place.layers.some((layer) => layer.item.key === item.key)),
    );
  const [first] = next;
  if (held.size === 0 && first !== undefined)
    give(
      first,
      places.find((place) => place.target !== null),
    );
  return next.map((item) => ({ item, key: held.get(item.key) ?? item.key }));
}

/** Whether a clause stands after `key` in `items`, so a separator follows it there. */
const followed = (items: readonly Item[], key: string) => {
  const at = items.findIndex((item) => item.key === key);
  return at !== -1 && at < items.length - 1;
};

/**
 * The places as a still sentence starts to change to `next`. A place that stays keeps its words
 * whole; one whose words change holds the old words whole and the new ones unseen, to cross; one
 * that arrives opens empty with its new words unseen. The separator after a place, which stood
 * before the clause after it, stays whole only where it stands between clauses on both sides before
 * and after, fades where it stood only before, and comes where it stands only after (rule 6).
 */
export function crossingOf(old: readonly Item[], next: readonly Item[]): Phase {
  const still = old.map((item): Place => ({
    key: item.key,
    layers: [{ item, mounts: 1 }],
    target: item,
    after: followed(old, item.key) ? { mounts: 1, to: 1 } : null,
    opens: false,
    arrived: false,
  }));
  return retarget(still, next);
}

/**
 * The places as a change under way turns toward newer words: each place keeps every words it holds,
 * which turn toward their new opacity from where they are, words that come back are the ones it
 * holds, and a clause new to the change opens empty (rule 1).
 */
export function retarget(places: readonly Place[], next: readonly Item[]): Phase {
  const goes = placesFor(places, next);
  const result = orderOf(
    places.map((place) => place.key),
    goes.map(({ key }) => key),
  ).map((key): Place => {
    const place = places.find((each) => each.key === key);
    const target = goes.find((each) => each.key === key)?.item ?? null;
    const layers = [...(place?.layers ?? [])];
    if (target !== null && !layers.some((layer) => alike(layer.item, target)))
      layers.push({ item: target, mounts: 0 });
    const after = target !== null && followed(next, target.key);
    return {
      key,
      layers,
      target,
      after:
        place?.after != null
          ? { mounts: place.after.mounts, to: after ? 1 : 0 }
          : after
            ? { mounts: 0, to: 1 }
            : null,
      opens: place === undefined,
      arrived: place?.arrived ?? true,
    };
  });
  return { kind: "crossing", places: result, next };
}

/**
 * The words that `next` brings back while they fade out, by place: the line reads how far each has
 * faded before it turns toward them, since words that come back from nearly gone would blink.
 */
export const returning = (places: readonly Place[], next: readonly Item[]) =>
  placesFor(places, next).flatMap(({ item, key }) => {
    const place = places.find((each) => each.key === key);
    if (place === undefined || (place.target !== null && alike(place.target, item))) return [];
    const layer = place.layers.find((each) => alike(each.item, item));
    return layer === undefined ? [] : [{ key, item: layer.item }];
  });

/** A place that closes with nothing shown after it needs no clipping, since nothing slides in. */
export const opensEnd = (places: readonly Place[], at: number) =>
  places[at]?.target === null && places.slice(at + 1).every((place) => place.arrived);
