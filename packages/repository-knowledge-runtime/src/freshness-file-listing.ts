// A changed file that one question cannot carry whole (ADR-1218): what the question is told of it.
// It gets the changed lines nearest to what the document says, how many of the changed places that
// belong to each name of the document are not among them, and the lines around the other names.
import {
  changedFile,
  linksOfNames,
  linksOfWords,
  type Link,
  type Place,
} from "./freshness-changed-places.js";
import { namesIn, type FreshnessDocumentTerms } from "./freshness-document-terms.js";
import { spokenWords } from "./freshness-spoken-words.js";
import { standingLines, type FreshnessStandingLines } from "./freshness-standing-lines.js";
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
  /** The lines around each name of the document for which no changed place was found. */
  standing?: FreshnessStandingLines[];
  /** How many more such names `standing` has no room for, left out when there is none. */
  standingMore?: number;
}

export interface FreshnessPartlyShownName {
  name: string;
  changed: number;
  unread: number;
}

/** With what the evidence says around them these fit one reviewer's excerpt of 6 KiB. */
const MAXIMUM_SHOWN_BYTES = 3_900;
const MAXIMUM_PARTLY_BYTES = 800;
/** What `shown` leaves of this is for the lines that stand. */
const MAXIMUM_LINES_BYTES = 4_800;
/** The unchanged lines shown on each side of a changed one. */
const CONTEXT_ROWS = 2;
/** The search for what still fits ends after this many changed places in turn did not. */
const MAXIMUM_REFUSALS = 48;
/** The innermost lines told of those a changed line stands below, and the letters of each. */
const TOLD_ENCLOSING_LINES = 3;
/** The lines with a name told of a run that does not show them. */
const TOLD_NAME_LINES = 2;
const TOLD_LETTERS = 60;

/**
 * The places in the order they are shown: a term that few places have says most about them, and
 * each term has its first place before another has its second.
 */
function* nearestFirst(found: ReadonlyMap<string, readonly Link[]>): Generator<Link> {
  const rarest = [...found.values()].sort((left, right) => left.length - right.length);
  const most = rarest.at(-1)?.length ?? 0;
  for (let turn = 0; turn < most; turn += 1)
    for (const links of rarest) if (turn < links.length) yield links[turn]!;
}

const linesOf = (row: DiffFile["hunks"][number]["rows"][number]): string[] =>
  row.kind === "context"
    ? [row.line.slice(1)]
    : [row.removed, row.added].flatMap((line) => (line === null ? [] : [line.slice(1)]));

const told = (line: string) => {
  const letters = [...line.trim()];
  return letters.length <= TOLD_LETTERS
    ? letters.join("")
    : `${letters.slice(0, TOLD_LETTERS).join("")}…`;
};

/** The places that are shown, each with the lines of the names it is shown for. */
type Shown = ReadonlyMap<Place, readonly string[]>;

/** The runs of rows that hold `places`, with `context` unchanged rows on each side, in file order. */
function runsOf(file: DiffFile, places: Shown): DiffSlice[] {
  const runs: Array<DiffSlice & { below: readonly string[]; nameLines: string[] }> = [];
  const ordered = [...places].sort(
    ([left], [right]) => left.hunk - right.hunk || left.row - right.row,
  );
  for (const [{ hunk, row, below }, nameLines] of ordered) {
    const { rows } = file.hunks[hunk]!;
    let from = row;
    let to = row + 1;
    // Another changed row is shown only for itself: it would count as read.
    while (from > 0 && row - from < CONTEXT_ROWS && rows[from - 1]!.kind === "context") from -= 1;
    while (to < rows.length && to - row <= CONTEXT_ROWS && rows[to]!.kind === "context") to += 1;
    const last = runs.at(-1);
    if (last?.hunk === hunk && from <= last.to) {
      last.to = to;
      last.nameLines.push(...nameLines);
    } else runs.push({ file: 0, hunk, from, to, below, nameLines: [...nameLines] });
  }
  return runs.map(({ below, nameLines, ...run }) => {
    const rows = file.hunks[run.hunk]!.rows.slice(run.from, run.to);
    const seen = new Set([...below, ...rows.flatMap(linesOf)]);
    const beside = [...new Set(nameLines)].filter((line) => !seen.has(line));
    const trailer = [
      below.slice(-TOLD_ENCLOSING_LINES).map(told).join(" > "),
      ...beside.slice(0, TOLD_NAME_LINES).map((line) => `~ ${told(line)}`),
    ].filter((part) => part !== "");
    return { ...run, trailer: trailer.map((part) => ` ${part}`).join("") };
  });
}

/** The most of `tiers`, the nearest first, that `MAXIMUM_SHOWN_BYTES` holds. */
function shownPlaces(
  file: DiffFile,
  tiers: ReadonlyArray<ReadonlyMap<string, readonly Link[]>>,
): { places: Shown; shown: string } {
  const places = new Map<Place, string[]>();
  let shown = "";
  let refusals = 0;
  const refused = new Set<Place>();
  for (const tier of tiers)
    for (const { place, nameLine } of nearestFirst(tier)) {
      if (refusals === MAXIMUM_REFUSALS) return { places, shown };
      if (places.has(place) || refused.has(place)) continue;
      places.set(place, nameLine === null ? [] : [nameLine]);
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

/** The first of `entries` that `maximumBytes` holds, each on a line, and how many it does not. */
function withinBytes<T>(
  entries: readonly T[],
  maximumBytes: number,
  lineOf: (entry: T) => string,
): { held: T[]; more: number } {
  let bytes = 0;
  const held = entries.filter((entry) => {
    const size = Buffer.byteLength(lineOf(entry)) + 1;
    if (bytes + size > maximumBytes) return false;
    bytes += size;
    return true;
  });
  return { held, more: entries.length - held.length };
}

/** The names with places left out, those with the fewest places first: they are the most telling. */
function partlyShown(
  found: ReadonlyMap<string, readonly Link[]>,
  shown: Shown,
): Pick<FreshnessFileListing, "partly" | "partlyMore"> {
  const names = [...found]
    .map(([name, links]) => ({
      name,
      changed: links.length,
      unread: links.filter(({ place }) => !shown.has(place)).length,
    }))
    .filter(({ unread }) => unread > 0)
    .sort((left, right) => left.changed - right.changed);
  const { held, more } = withinBytes(names, MAXIMUM_PARTLY_BYTES, partlyLine);
  return {
    ...(held.length === 0 ? {} : { partly: held }),
    ...(more === 0 ? {} : { partlyMore: more }),
  };
}

const standingText = ({ name, lines, text }: FreshnessStandingLines) =>
  `${name}${lines === 1 ? "" : `, one of ${lines} lines with it`}:\n${text}`;

function toldStanding(
  standing: readonly FreshnessStandingLines[],
  shown: string,
): Pick<FreshnessFileListing, "standing" | "standingMore"> {
  const room = MAXIMUM_LINES_BYTES - Buffer.byteLength(shown);
  const { held, more } = withinBytes(standing, room, standingText);
  return {
    ...(held.length === 0 ? {} : { standing: held }),
    ...(more === 0 ? {} : { standingMore: more }),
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
  const changed = changedFile(file, input.path, input.text);
  const own = spokenWords(input.path);
  const lacked = namesIn(input.lacked).filter((name) => {
    const spoken = spokenWords(name);
    return spoken.trim() !== "" && !own.includes(spoken);
  });
  const all = [...new Set([...names, ...lacked])];
  const links = linksOfNames(changed, input.path, all);
  const of = (terms: readonly string[]) =>
    new Map([...links].filter(([name]) => terms.includes(name)));
  const { places: read, shown } = shownPlaces(file, [
    of(lacked),
    of(names),
    linksOfWords(changed, nearWords),
    linksOfWords(changed, otherWords),
  ]);
  const standing = standingLines(
    input.text.split("\n"),
    // What an earlier answer lacked goes first here too.
    [...new Set([...lacked, ...names])].filter((name) => !links.has(name)),
    [...nearWords, ...otherWords],
  );
  return {
    changed: changed.places.length,
    unread: changed.places.length - read.size,
    shown,
    ...partlyShown(links, read),
    ...toldStanding(standing, shown),
  };
}

/**
 * The listing of the file at `path` as evidence. It says all that the listing does: a reviewer gets
 * the evidence alone and would refuse a correction that rests on what it does not see.
 */
export function freshnessFileListingText(path: string, listing: FreshnessFileListing): string {
  const { changed, unread, shown, partly = [], partlyMore = 0 } = listing;
  const { standing = [], standingMore = 0 } = listing;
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
    ...(standing.length === 0
      ? []
      : [
          "lines of this file as they are now, around other names in the document:",
          ...standing.map(standingText),
        ]),
    ...(standingMore === 0 ? [] : [`${standingMore} more such names, not told of here`]),
  ].join("\n");
}
