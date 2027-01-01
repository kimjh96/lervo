// A changed file that one question cannot carry whole (ADR-1218): what the question is told of it.
// It gets the changed lines nearest to what the document says, and how many of the changed places
// that belong to each name of the document are not among them.
import { enclosingLines } from "./freshness-enclosing-lines.js";
import { namesIn, type FreshnessDocumentTerms } from "./freshness-document-terms.js";
import { spokenWords } from "./freshness-spoken-words.js";
import { parseDiff, renderDiff, type DiffFile, type DiffSlice } from "./freshness-unified-diff.js";

/** What a question over a file is told instead of its whole change. */
export interface FreshnessFileListing {
  /** The changed places of the file: one removed line, one added line, or one replaced by another. */
  changed: number;
  /** The changed places that `shown` leaves out. */
  unread: number;
  /** The nearest changed lines as a diff, each header with the lines they stand below. */
  shown: string;
  /** The names of the document with changed places that `shown` leaves out. */
  partly?: FreshnessPartlyShownName[];
  /** How many more such names `partly` has no room for, left out when there is none. */
  partlyMore?: number;
}

export interface FreshnessPartlyShownName {
  name: string;
  changed: number;
  unread: number;
}

/** With what the evidence says around them these fit one reviewer's excerpt of 6 KiB. */
const MAXIMUM_SHOWN_BYTES = 4_200;
const MAXIMUM_PARTLY_BYTES = 1_000;
/** The unchanged lines shown on each side of a changed one. */
const CONTEXT_ROWS = 2;
/** A name this near to a changed line, and not changed itself, may be what the line is about. */
const NEAR_ROWS = 3;
/** The search for what still fits ends after this many changed places in turn did not. */
const MAXIMUM_REFUSALS = 48;
/** The innermost lines told of those a changed line stands below, and the letters of each. */
const TOLD_ENCLOSING_LINES = 3;
const TOLD_LETTERS = 60;

/** One changed row of the diff with every word that belongs to it. */
interface Place {
  hunk: number;
  row: number;
  /** The words of its own lines and of the lines near to it and above it, as `spokenWords` writes them. */
  words: string;
  below: readonly string[];
}

const linesOf = (row: DiffFile["hunks"][number]["rows"][number]): string[] =>
  row.kind === "context"
    ? [row.line.slice(1)]
    : [row.removed, row.added].flatMap((line) => (line === null ? [] : [line.slice(1)]));

/** Every changed row of `file`, whose path is `path` and whose text is now `text`. */
function changedPlaces(file: DiffFile, path: string, text: string): Place[] {
  const standsBelow = enclosingLines(path, text);
  return file.hunks.flatMap(({ newFirst, rows }, hunk) => {
    let at = newFirst;
    return rows.flatMap((row, index): Place[] => {
      const line = at;
      if (row.kind === "context" || row.added !== null) at += 1;
      if (row.kind === "context") return [];
      const own = linesOf(row);
      const below = standsBelow(own.at(-1)!, line);
      const near = rows
        .slice(Math.max(0, index - NEAR_ROWS), index + NEAR_ROWS + 1)
        .filter(({ kind }) => kind === "context")
        .flatMap(linesOf);
      return [
        { hunk, row: index, below, words: [...own, ...near, ...below].map(spokenWords).join("") },
      ];
    });
  });
}

/** The places that belong to each of `terms`, for the terms that have one. */
function placesOf(places: readonly Place[], terms: readonly string[]): Map<string, Place[]> {
  const byWord = new Map<string, Place[]>();
  for (const place of places)
    for (const word of new Set(place.words.split(" "))) {
      const held = byWord.get(word);
      if (held === undefined) byWord.set(word, [place]);
      else held.push(place);
    }
  const found = new Map<string, Place[]>();
  for (const term of terms) {
    const spoken = spokenWords(term);
    const [first = ""] = spoken.trim().split(" ");
    const held = (byWord.get(first) ?? []).filter(({ words }) => words.includes(spoken));
    if (held.length > 0) found.set(term, held);
  }
  return found;
}

/**
 * The places in the order they are shown: a term that few places have says most about them, and
 * each term has its first place before another has its second.
 */
function* nearestFirst(found: ReadonlyMap<string, readonly Place[]>): Generator<Place> {
  const rarest = [...found.values()].sort((left, right) => left.length - right.length);
  const most = rarest.at(-1)?.length ?? 0;
  for (let turn = 0; turn < most; turn += 1)
    for (const places of rarest) if (turn < places.length) yield places[turn]!;
}

const told = (line: string) => {
  const letters = [...line.trim()];
  return letters.length <= TOLD_LETTERS
    ? letters.join("")
    : `${letters.slice(0, TOLD_LETTERS).join("")}…`;
};

/** The runs of rows that hold `places`, with `context` unchanged rows on each side, in file order. */
function runsOf(file: DiffFile, places: ReadonlySet<Place>): DiffSlice[] {
  const runs: DiffSlice[] = [];
  const ordered = [...places].sort((left, right) => left.hunk - right.hunk || left.row - right.row);
  for (const { hunk, row, below } of ordered) {
    const { rows } = file.hunks[hunk]!;
    let from = row;
    let to = row + 1;
    // Another changed row is shown only for itself: it would count as read.
    while (from > 0 && row - from < CONTEXT_ROWS && rows[from - 1]!.kind === "context") from -= 1;
    while (to < rows.length && to - row <= CONTEXT_ROWS && rows[to]!.kind === "context") to += 1;
    const last = runs.at(-1);
    if (last?.hunk === hunk && from <= last.to) last.to = to;
    else {
      const trailer = below.slice(-TOLD_ENCLOSING_LINES).map(told).join(" > ");
      runs.push({ file: 0, hunk, from, to, trailer: trailer === "" ? "" : ` ${trailer}` });
    }
  }
  return runs;
}

/** The most of `tiers`, the nearest first, that `MAXIMUM_SHOWN_BYTES` holds. */
function shownPlaces(
  file: DiffFile,
  tiers: ReadonlyArray<ReadonlyMap<string, readonly Place[]>>,
): { places: Set<Place>; shown: string } {
  const places = new Set<Place>();
  let shown = "";
  let refusals = 0;
  const refused = new Set<Place>();
  for (const tier of tiers)
    for (const place of nearestFirst(tier)) {
      if (refusals === MAXIMUM_REFUSALS) return { places, shown };
      if (places.has(place) || refused.has(place)) continue;
      places.add(place);
      const next = renderDiff([file], runsOf(file, places));
      if (Buffer.byteLength(next) <= MAXIMUM_SHOWN_BYTES) {
        shown = next;
        refusals = 0;
      } else {
        places.delete(place);
        refused.add(place);
        refusals += 1;
      }
    }
  return { places, shown };
}

const partlyLine = ({ name, changed, unread }: FreshnessPartlyShownName) =>
  `${name}: ${unread} of ${changed} not shown`;

/** The names with places left out, those with the fewest places first: they are the most telling. */
function partlyShown(
  found: ReadonlyMap<string, readonly Place[]>,
  shown: ReadonlySet<Place>,
): Pick<FreshnessFileListing, "partly" | "partlyMore"> {
  const partly: FreshnessPartlyShownName[] = [];
  let bytes = 0;
  let more = 0;
  const names = [...found]
    .map(([name, places]) => ({
      name,
      changed: places.length,
      unread: places.filter((place) => !shown.has(place)).length,
    }))
    .filter(({ unread }) => unread > 0)
    .sort((left, right) => left.changed - right.changed);
  for (const entry of names) {
    const size = Buffer.byteLength(partlyLine(entry)) + 1;
    if (bytes + size > MAXIMUM_PARTLY_BYTES) more += 1;
    else {
      bytes += size;
      partly.push(entry);
    }
  }
  return {
    ...(partly.length === 0 ? {} : { partly }),
    ...(more === 0 ? {} : { partlyMore: more }),
  };
}

/**
 * What a question is told of the change `diff` of the file at `path`, whose text is now `text`.
 * Null when the change is not one file's lines, which nothing here can tell of.
 */
export function freshnessFileListing(input: {
  diff: string;
  path: string;
  text: string;
  terms: FreshnessDocumentTerms;
  /** What an earlier answer to this question said it lacked: what it names comes first. */
  lacked: string;
}): FreshnessFileListing | null {
  const files = parseDiff(input.diff);
  const [file] = files ?? [];
  if (file === undefined || files!.length !== 1) return null;
  const { names, nearWords, otherWords } = input.terms;
  const places = changedPlaces(file, input.path, input.text);
  const own = spokenWords(input.path);
  const lacked = namesIn(input.lacked).filter((name) => {
    const spoken = spokenWords(name);
    return spoken.trim() !== "" && !own.includes(spoken);
  });
  const named = placesOf(places, [...new Set([...names, ...lacked])]);
  const of = (terms: readonly string[]) =>
    new Map([...named].filter(([name]) => terms.includes(name)));
  const { places: read, shown } = shownPlaces(file, [
    of(lacked),
    of(names),
    placesOf(places, nearWords),
    placesOf(places, otherWords),
  ]);
  return {
    changed: places.length,
    unread: places.length - read.size,
    shown,
    ...partlyShown(named, read),
  };
}

/**
 * The listing of the file at `path` as evidence. It says all that the listing does: a reviewer gets
 * the evidence alone and would refuse a correction that rests on what it does not see.
 */
export function freshnessFileListingText(path: string, listing: FreshnessFileListing): string {
  const { changed, unread, shown, partly = [], partlyMore = 0 } = listing;
  return [
    path,
    `${unread} of the ${changed} changed places of this file are not shown.`,
    ...(partly.length === 0
      ? []
      : [
          "names in the document with changed places that are not shown:",
          ...partly.map(partlyLine),
        ]),
    ...(partlyMore === 0 ? [] : [`${partlyMore} more such names, not told of here`]),
    ...(shown === "" ? [] : ["the changed places nearest to what the document says:", shown]),
  ].join("\n");
}
