// The changed places of one file, and which of them belong to a name or a word of a document.
import { enclosingLines } from "./freshness-enclosing-lines.js";
import { nameBlocks } from "./freshness-name-blocks.js";
import { spokenWords } from "./freshness-spoken-words.js";
import { changeSides, type DiffFile, type SideLine } from "./freshness-unified-diff.js";

/** A name this near to a changed line, and not changed itself, may be what the line is about. */
const NEAR_ROWS = 3;

/** One changed row of the diff with the words it is found by, as `spokenWords` writes them. */
export interface Place {
  hunk: number;
  row: number;
  /** Those of its own lines and of the lines it stands below, before and after the change. */
  own: string;
  /** Those of the unchanged lines near to it. */
  near: string;
  below: readonly string[];
}

/** A place that belongs to a name, with the line of the name when that is another one. */
export interface Link {
  place: Place;
  distance: number;
  nameLine: string | null;
}

/** A file before and after its change, and the changed rows in the order of the diff. */
interface ChangedFile {
  sides: ReadonlyArray<readonly SideLine[]>;
  places: readonly Place[];
  placeOf: (line: SideLine) => Place | null;
}

/** `file`, whose path is `path` and whose text is now `text`. */
export function changedFile(file: DiffFile, path: string, text: string): ChangedFile {
  const { before, after } = changeSides(file, text);
  const sides = [before, after];
  const places = new Map<string, Place>();
  const key = ({ hunk, row }: { hunk: number; row: number }) => `${hunk}:${row}`;
  for (const side of sides) {
    const standsBelow = enclosingLines(path, side.map((line) => line.text).join("\n"));
    for (const [index, { text: line, changed }] of side.entries()) {
      if (changed === null) continue;
      const below = standsBelow(line, index + 1);
      const near = side
        .slice(Math.max(0, index - NEAR_ROWS), index + NEAR_ROWS + 1)
        .filter((other) => other.changed === null);
      const earlier = places.get(key(changed));
      places.set(key(changed), {
        ...changed,
        // What it stands below now is told; what it stood below before counts for its words.
        below,
        own: (earlier?.own ?? "") + [line, ...below].map(spokenWords).join(""),
        near: (earlier?.near ?? "") + near.map((other) => spokenWords(other.text)).join(""),
      });
    }
  }
  return {
    sides,
    places: [...places.values()].sort(
      (left, right) => left.hunk - right.hunk || left.row - right.row,
    ),
    placeOf: ({ changed }) => (changed === null ? null : places.get(key(changed))!),
  };
}

/** Finds the entries whose words hold a term, by the words of each. */
function termFinder<T>(entries: readonly T[], wordsOf: (entry: T) => string) {
  const byWord = new Map<string, Array<{ entry: T; words: string }>>();
  for (const entry of entries) {
    const words = wordsOf(entry);
    for (const word of new Set(words.split(" "))) {
      const held = byWord.get(word);
      if (held === undefined) byWord.set(word, [{ entry, words }]);
      else held.push({ entry, words });
    }
  }
  return (term: string): T[] => {
    const spoken = spokenWords(term);
    const [first = ""] = spoken.trim().split(" ");
    return (byWord.get(first) ?? [])
      .filter(({ words }) => words.includes(spoken))
      .map(({ entry }) => entry);
  };
}

/** The places that have each of `words` beside them, for the words that have one. */
export function linksOfWords(
  { places }: ChangedFile,
  words: readonly string[],
): Map<string, readonly Link[]> {
  const find = termFinder(places, ({ own, near }) => own + near);
  return new Map(
    words.flatMap((word) => {
      const links = find(word).map((place) => ({ place, distance: 0, nameLine: null }));
      return links.length === 0 ? [] : [[word, links] as const];
    }),
  );
}

/**
 * What the file says of each of `names`: the changed places that belong to it, the nearest first,
 * and whether it stands only where nothing around it changed. A place belongs to a name that is on
 * its own lines, above it with less indent, or in the same block.
 */
export function linksOfNames(
  file: ChangedFile,
  path: string,
  names: readonly string[],
): { links: Map<string, readonly Link[]>; unchanged: string[] } {
  const findPlaces = termFinder(file.places, ({ own }) => own);
  const sides = file.sides.map((side) => ({
    side,
    find: termFinder([...side.keys()], (at) => spokenWords(side[at]!.text)),
    blockOf: nameBlocks(
      path,
      side.map(({ text }) => text),
    ),
  }));
  const links = new Map<string, readonly Link[]>();
  const unchanged: string[] = [];
  for (const name of names) {
    const found = new Map<Place, Link>(
      findPlaces(name).map((place) => [place, { place, distance: 0, nameLine: null }]),
    );
    let stands = false;
    let followed = true;
    for (const { side, find, blockOf } of sides)
      for (const at of find(name)) {
        stands = true;
        const { lines, whole } = blockOf(at);
        followed &&= whole;
        const nameLine = side[at]!.text;
        for (const line of lines) {
          const place = file.placeOf(side[line]!);
          const distance = Math.abs(line - at);
          if (place !== null && distance < (found.get(place)?.distance ?? Infinity))
            found.set(place, { place, distance, nameLine });
        }
        // So near but in another block it may be about the name or not, so nothing is said of it.
        const near = side.slice(Math.max(0, at - NEAR_ROWS), at + NEAR_ROWS + 1);
        followed &&= near.every(({ changed }) => changed === null);
      }
    if (found.size > 0)
      links.set(
        name,
        [...found.values()].sort((left, right) => left.distance - right.distance),
      );
    else if (stands && followed) unchanged.push(name);
  }
  return { links, unchanged };
}
