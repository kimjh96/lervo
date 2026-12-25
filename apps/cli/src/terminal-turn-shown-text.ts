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
// when it has fewer. A result line that matches no source line, such as a prefixed blank line or a
// diff's other side, leaves a run as it is; one that matches a source line that does not continue
// the run ends it.
//
// Documents share passages: metadata, dates, and lists of related documents. A passage of the
// source shown inside other text may be that text's own copy, or the source itself shown after a
// file name, a count, or a cut first line; the text alone cannot tell the two apart. So a run shows
// the source only where it begins as the source's text: at the source's first counted line, at the
// result's first counted line, or right after a counted line of the same source's own run. A run
// that begins after any other counted line and reaches the same length leaves the source possibly
// shown: neither read nor unread. A pure decision: the caller reads the sources' text.

/** The shortest trimmed line that counts; a shorter one rarely tells its source apart. */
const SHOWN_LINE_CHARACTERS = 20;
/** How many counted lines of a source one result must show in a row for the source to count. */
const SHOWN_RUN_LINES = 3;

/** Which sources one result shows, by the paths the caller gave. */
export interface ShownIn {
  /** The sources whose text the result shows. */
  readonly shown: readonly string[];
  /** The sources the result shows only inside other text, which may be that text's copy. */
  readonly possible: readonly string[];
}

export interface ShownSources {
  shownIn(output: string): ShownIn;
  /** The sources with no counted line, whose reading no result's text can show. */
  readonly unjudged: readonly string[];
}

/** Where a source line stands in the result: its run's length, and whether the run may count. */
interface RunState {
  readonly length: number;
  /** The run began after a counted line of other text, so it may be that text's copy. */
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

export function shownSources(
  sources: readonly { readonly path: string; readonly text: string }[],
): ShownSources {
  // Source lines by their last SHOWN_LINE_CHARACTERS characters, which a matching result line
  // ends with too.
  const byEnding = new Map<string, SourceLine[]>();
  const needed: number[] = [];
  const unjudged: string[] = [];
  // Each counted line's source, by its place among all sources' counted lines.
  const sourceOf: number[] = [];
  let id = 0;
  sources.forEach((source, position) => {
    const lines = countedLines(source.text);
    needed.push(Math.min(SHOWN_RUN_LINES, lines.length));
    if (lines.length === 0) unjudged.push(source.path);
    lines.forEach((line, index) => {
      sourceOf.push(position);
      const entry = { source: position, index, id: id++, line };
      const ending = line.slice(-SHOWN_LINE_CHARACTERS);
      const same = byEnding.get(ending);
      if (same === undefined) byEnding.set(ending, [entry]);
      else same.push(entry);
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
        for (const entry of byEnding.get(line.slice(-SHOWN_LINE_CHARACTERS)) ?? []) {
          if (!line.endsWith(entry.line)) continue;
          const before = entry.index === 0 ? undefined : runs.get(entry.id - 1);
          const state: RunState =
            before === undefined
              ? {
                  length: 1,
                  embedded: entry.index !== 0 && previous !== null && !previous.has(entry.source),
                }
              : { length: before.length + 1, embedded: before.embedded };
          next.set(entry.id, state);
          if (state.length >= needed[entry.source]!)
            (state.embedded ? possible : shown).add(entry.source);
        }
        if (next.size > 0) runs = next;
        previous = new Set(
          [...next].flatMap(([id, state]) => (state.embedded ? [] : [sourceOf[id]!])),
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
