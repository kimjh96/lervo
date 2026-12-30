// Which of a turn's selected sources a tool result showed the model (ADR-0874). The model reads
// only what a call returned to it, so a source counts as read when a result's text carries a run of
// its lines, whatever tool ran: a file tool, a shell command such as `sed -n` or `cat`, or a search
// that printed the lines around a match. The call's words are never parsed for what it reads; only
// the text that came back is compared, so no list of reading programs exists to keep complete.
//
// A line counts only when it is long enough to tell its source apart; shorter lines and blank lines
// are skipped on both sides. A result line matches a source line when it ends with it, so a
// line-number or path prefix (`cat -n`, `grep -n`, a diff mark) keeps the match. A source counts
// once one result shows SHOWN_RUN_LINES of its counted lines one after another, or all of them
// when it has fewer; one given as `whole` needs all of them (ADR-1132). A result line that matches no source line, such as a prefixed blank line or a
// diff's other side, leaves a run as it is; one that matches a source line that does not continue
// the run ends it.
//
// Documents share passages: metadata, dates, and lists of related documents. A passage of the
// source shown inside other text may be that text's own copy, or the source itself shown after a
// file name, a count, or a cut first line; the text alone cannot tell the two apart. So a run shows
// the source only where it begins as the source's text: at the source's first counted line, at the
// result's first counted line, or right after a counted line of the same source's own run. A run
// that begins after any other counted line and reaches the same length leaves the source possibly
// shown: neither read nor unread.
//
// A call can cut long lines short (`cut -c1-300`). A result line whose end is the beginning of a
// longer source line is that line cut short: it carries the source's run on, but part of the line
// never came back, so a run that reaches its length only with cut lines leaves the source possibly
// shown (ADR-1039). A pure decision: the caller reads the sources' text.

/** The shortest trimmed line that counts; a shorter one rarely tells its source apart. */
const SHOWN_LINE_CHARACTERS = 20;
/** How many counted lines of a source one result must show in a row for the source to count. */
const SHOWN_RUN_LINES = 3;
/** How many numbers tell source beginnings apart before their text is compared; a prime. */
const BEGINNING_MARKS = 1_048_573;

/** Which sources one result shows, by the paths the caller gave. */
export interface ShownIn {
  /** The sources whose text the result shows. */
  readonly shown: readonly string[];
  /** The sources the result shows only inside other text, which may be its copy, or cut short. */
  readonly possible: readonly string[];
}

export interface ShownSources {
  shownIn(output: string): ShownIn;
  /** The sources with no counted line, whose reading no result's text can show. */
  readonly unjudged: readonly string[];
}

/** Where a source line stands in the result: its run's length, and whether the run may count. */
interface RunState {
  /** The lines in a row, whole or cut short. */
  readonly length: number;
  /** The whole lines in a row up to this one; 0 at a line cut short. */
  readonly whole: number;
  /** The whole lines began after a counted line of other text, so they may be that text's copy. */
  readonly embedded: boolean;
}

interface SourceLine {
  readonly source: number;
  /** The line's place among its source's counted lines. */
  readonly index: number;
  /** The line's place among all sources' counted lines, so a source's next line is `id + 1`. */
  readonly id: number;
  readonly line: string;
}

function countedLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length >= SHOWN_LINE_CHARACTERS);
}

/** A text to look for in results, under the path or key the caller knows it by. */
export interface LookedFor {
  readonly path: string;
  readonly text: string;
  /** Whether only all of its counted lines show it, not a run of them. */
  readonly whole?: boolean;
}

export function shownSources(sources: readonly LookedFor[]): ShownSources {
  // Source lines by their last SHOWN_LINE_CHARACTERS characters, which a matching result line
  // ends with too.
  const byEnding = new Map<string, SourceLine[]>();
  const needed: number[] = [];
  const unjudged: string[] = [];
  // The same lines by their first characters, which a result line that cuts them short holds.
  const byBeginning = new Map<string, SourceLine[]>();
  const beginnings = new Uint8Array(BEGINNING_MARKS);
  // Each counted line's source, by its place among all sources' counted lines.
  const sourceOf: number[] = [];
  let id = 0;
  sources.forEach((source, position) => {
    const lines = countedLines(source.text);
    needed.push(source.whole === true ? lines.length : Math.min(SHOWN_RUN_LINES, lines.length));
    if (lines.length === 0) unjudged.push(source.path);
    lines.forEach((line, index) => {
      sourceOf.push(position);
      const entry = { source: position, index, id: id++, line };
      addTo(byEnding, line.slice(-SHOWN_LINE_CHARACTERS), entry);
      addTo(byBeginning, line.slice(0, SHOWN_LINE_CHARACTERS), entry);
      beginnings[beginningMark(line, 0)] = 1;
    });
  });
  return {
    unjudged,
    shownIn(output) {
      const shown = new Set<number>();
      const possible = new Set<number>();
      // The run each source line the last matching result line matched ends.
      let runs = new Map<number, RunState>();
      // The sources whose own runs the last counted result line continued or began; null before
      // the first counted line.
      let previous: ReadonlySet<number> | null = null;
      for (const raw of output.split("\n")) {
        const line = raw.trim();
        if (line.length < SHOWN_LINE_CHARACTERS) continue;
        const next = new Map<number, RunState>();
        const reach = (entry: SourceLine, whole: boolean) => {
          const before = entry.index === 0 ? undefined : runs.get(entry.id - 1);
          const state: RunState = {
            length: (before?.length ?? 0) + 1,
            whole: whole ? (before?.whole ?? 0) + 1 : 0,
            embedded:
              before !== undefined && before.whole > 0
                ? before.embedded
                : entry.index !== 0 && previous !== null && !previous.has(entry.source),
          };
          next.set(entry.id, state);
          if (state.whole >= needed[entry.source]! && !state.embedded) shown.add(entry.source);
          else if (state.length >= needed[entry.source]!) possible.add(entry.source);
        };
        for (const entry of byEnding.get(line.slice(-SHOWN_LINE_CHARACTERS)) ?? [])
          if (line.endsWith(entry.line)) reach(entry, true);
        const wholeLine = next.size > 0;
        // A line that repeats its own beginning, such as a table's rule, also ends in the middle of
        // itself; the whole line is what the result shows.
        for (const entry of cutShort(line, byBeginning, beginnings))
          if (!next.has(entry.id)) reach(entry, false);
        // Only a whole line ends the runs it does not continue: a cut one may be other text, so it
        // leaves a whole run that stands at the same source line whole.
        if (wholeLine) runs = next;
        else
          for (const [reached, state] of next) {
            const kept = runs.get(reached);
            runs.set(
              reached,
              kept !== undefined && kept.whole > 0
                ? { ...kept, length: Math.max(kept.length, state.length) }
                : state,
            );
          }
        previous = new Set(
          [...next].flatMap(([reached, state]) =>
            state.whole === 0 || state.embedded ? [] : [sourceOf[reached]!],
          ),
        );
      }
      const path = (position: number) => sources[position]!.path;
      return {
        shown: [...shown].map(path),
        possible: [...possible].filter((position) => !shown.has(position)).map(path),
      };
    },
  };
}

/** The source lines `line` ends in the middle of: its end is their beginning, not all of them. */
function cutShort(
  line: string,
  byBeginning: ReadonlyMap<string, readonly SourceLine[]>,
  beginnings: Uint8Array,
): SourceLine[] {
  const found: SourceLine[] = [];
  for (let at = 0; at + SHOWN_LINE_CHARACTERS <= line.length; at += 1) {
    if (beginnings[beginningMark(line, at)] === 0) continue;
    const same = byBeginning.get(line.slice(at, at + SHOWN_LINE_CHARACTERS));
    if (same === undefined) continue;
    const rest = line.slice(at);
    for (const entry of same)
      if (entry.line.length > rest.length && entry.line.startsWith(rest)) found.push(entry);
  }
  return found;
}

/**
 * A number for the counted characters of `line` from `at`, read from four of them. Most places of a
 * result line begin no source line, and this tells so without cutting a string at each of them.
 */
function beginningMark(line: string, at: number): number {
  let mark = line.charCodeAt(at);
  mark = Math.imul(mark, 131) + line.charCodeAt(at + 2);
  mark = Math.imul(mark, 131) + line.charCodeAt(at + 7);
  mark = Math.imul(mark, 131) + line.charCodeAt(at + SHOWN_LINE_CHARACTERS - 1);
  return (mark >>> 0) % BEGINNING_MARKS;
}

function addTo(index: Map<string, SourceLine[]>, key: string, entry: SourceLine): void {
  const same = index.get(key);
  if (same === undefined) index.set(key, [entry]);
  else same.push(entry);
}
