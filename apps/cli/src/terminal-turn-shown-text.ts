// Which of a turn's selected sources a tool result showed the model (ADR-0868). The model reads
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
// the run ends it. A pure decision: the caller reads the sources' text.

/** The shortest trimmed line that counts; a shorter one rarely tells its source apart. */
const SHOWN_LINE_CHARACTERS = 20;
/** How many counted lines of a source one result must show in a row for the source to count. */
const SHOWN_RUN_LINES = 3;

export interface ShownSources {
  /** The sources whose text `output` shows, by the paths the caller gave. */
  shownIn(output: string): readonly string[];
  /** The sources with no counted line, whose reading no result's text can show. */
  readonly unjudged: readonly string[];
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
  let id = 0;
  sources.forEach((source, position) => {
    const lines = countedLines(source.text);
    needed.push(Math.min(SHOWN_RUN_LINES, lines.length));
    if (lines.length === 0) unjudged.push(source.path);
    lines.forEach((line, index) => {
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
      // The run each source line the last matching result line matched ends.
      let runs = new Map<number, number>();
      for (const raw of output.split("\n")) {
        const line = raw.trim();
        if (line.length < SHOWN_LINE_CHARACTERS) continue;
        const next = new Map<number, number>();
        for (const entry of byEnding.get(line.slice(-SHOWN_LINE_CHARACTERS)) ?? []) {
          if (!line.endsWith(entry.line)) continue;
          const run = (entry.index === 0 ? 0 : (runs.get(entry.id - 1) ?? 0)) + 1;
          next.set(entry.id, run);
          if (run >= needed[entry.source]!) shown.add(entry.source);
        }
        if (next.size > 0) runs = next;
      }
      return [...shown].map((position) => sources[position]!.path);
    },
  };
}
