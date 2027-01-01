// Pure: a unified diff read as files, hunks, and rows, and written again from any runs of its rows
// with the line numbers of the whole diff. A row is a context line or the k-th removed line of a
// change with its k-th added line, so a removal never goes without the line that replaced it.

/** A context line, or the removed and added lines that one position of a change replaces. */
export type DiffRow =
  | { kind: "context"; line: string }
  | { kind: "change"; removed: string | null; added: string | null };

interface Hunk {
  /** The one-based first old and new line the hunk covers, even when a side covers none. */
  oldFirst: number;
  newFirst: number;
  /** What follows the second `@@` of the header, such as the enclosing function. */
  trailer: string;
  rows: DiffRow[];
}

export interface DiffFile {
  header: string[];
  hunks: Hunk[];
}

/** One run of rows of one hunk of one file. */
export interface DiffSlice {
  file: number;
  hunk: number;
  from: number;
  to: number;
  /** What its header says in place of the trailer of the whole hunk. */
  trailer?: string;
}

/** One line of a file before or after a change, with the changed row of the diff that holds it. */
export interface SideLine {
  text: string;
  changed: { hunk: number; row: number } | null;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/u;

/** The first line a hunk side covers: git names the line before a side that covers none. */
const firstLine = (start: string, count: string | undefined) =>
  count === "0" ? Number(start) + 1 : Number(start);

/** Accumulates one file's hunks while a diff is read line by line. */
class DiffReader {
  readonly files: DiffFile[] = [];
  private removed: string[] = [];
  private added: string[] = [];
  /** Appends a `\ No newline at end of file` marker to the line read before it. */
  private mark: ((marker: string) => void) | null = null;

  private get hunk(): Hunk | undefined {
    return this.files.at(-1)?.hunks.at(-1);
  }

  /** Pairs the open change's removed and added lines into rows. */
  private flush(): void {
    const count = Math.max(this.removed.length, this.added.length);
    for (let index = 0; index < count; index += 1)
      this.hunk!.rows.push({
        kind: "change",
        removed: this.removed[index] ?? null,
        added: this.added[index] ?? null,
      });
    this.removed = [];
    this.added = [];
  }

  /** Reads one line; false when the diff is not one this reader can cut. */
  read(line: string): boolean {
    if (line.startsWith("diff --git ")) {
      if (this.hunk !== undefined) this.flush();
      this.files.push({ header: [line], hunks: [] });
      this.mark = null;
      return true;
    }
    const file = this.files.at(-1);
    if (file === undefined) return false;
    const header = HUNK_HEADER.exec(line);
    if (header !== null) {
      if (this.hunk !== undefined) this.flush();
      const [, oldStart, oldCount, newStart, newCount, trailer] = header;
      file.hunks.push({
        oldFirst: firstLine(oldStart!, oldCount),
        newFirst: firstLine(newStart!, newCount),
        trailer: trailer!,
        rows: [],
      });
      this.mark = null;
      return true;
    }
    if (this.hunk === undefined) {
      file.header.push(line);
      return true;
    }
    if (line.startsWith("\\")) {
      if (this.mark === null) return false;
      this.mark(line);
      this.mark = null;
      return true;
    }
    const side = line.startsWith("-") ? this.removed : line.startsWith("+") ? this.added : null;
    if (side !== null) {
      const index = side.push(line) - 1;
      this.mark = (marker) => (side[index] = `${side[index]}\n${marker}`);
      return true;
    }
    this.flush();
    const row = { kind: "context" as const, line };
    this.hunk.rows.push(row);
    this.mark = (marker) => (row.line = `${row.line}\n${marker}`);
    return true;
  }

  finish(): DiffFile[] | null {
    if (this.hunk !== undefined) this.flush();
    return this.files.some((file) => file.hunks.length > 0) ? this.files : null;
  }
}

/** The files and hunks of `diff`, or null when it is not a unified diff with a hunk. */
export function parseDiff(diff: string): DiffFile[] | null {
  const reader = new DiffReader();
  const lines = (diff.endsWith("\n") ? diff.slice(0, -1) : diff).split("\n");
  for (const line of lines) if (!reader.read(line)) return null;
  return reader.finish();
}

/** Every line of `file` before and after its change, read from the diff and the text it is now. */
export function changeSides(
  file: DiffFile,
  text: string,
): { before: SideLine[]; after: SideLine[] } {
  const now = text.split("\n");
  const before: SideLine[] = [];
  const after: SideLine[] = [];
  const unchanged = (to: number) => {
    for (const line of now.slice(after.length, to)) {
      before.push({ text: line, changed: null });
      after.push({ text: line, changed: null });
    }
  };
  // A marker of a missing last newline stands behind its line.
  const written = (line: string) => line.split("\n", 1)[0]!.slice(1);
  for (const [hunk, { newFirst, rows }] of file.hunks.entries()) {
    unchanged(newFirst - 1);
    for (const [row, change] of rows.entries()) {
      if (change.kind === "context") unchanged(after.length + 1);
      else {
        const { removed, added } = change;
        if (removed !== null) before.push({ text: written(removed), changed: { hunk, row } });
        if (added !== null) after.push({ text: written(added), changed: { hunk, row } });
      }
    }
  }
  unchanged(now.length);
  return { before, after };
}

/** The lines of `count` a side covers from `first`, as a hunk header writes them. */
const side = (first: number, count: number) => `${count === 0 ? first - 1 : first},${count}`;

/** One hunk's rows `from` to `to`, with the header those rows alone have. */
function renderSlice(hunk: Hunk, { from, to, trailer }: DiffSlice): string[] {
  const covers = (row: DiffRow, which: "removed" | "added") =>
    row.kind === "context" || row[which] !== null ? 1 : 0;
  const count = (rows: readonly DiffRow[], which: "removed" | "added") =>
    rows.reduce((sum, row) => sum + covers(row, which), 0);
  const before = hunk.rows.slice(0, from);
  const rows = hunk.rows.slice(from, to);
  const body: string[] = [];
  let removed: string[] = [];
  let added: string[] = [];
  for (const row of rows) {
    if (row.kind === "change") {
      if (row.removed !== null) removed.push(row.removed);
      if (row.added !== null) added.push(row.added);
      continue;
    }
    body.push(...removed, ...added, row.line);
    removed = [];
    added = [];
  }
  body.push(...removed, ...added);
  const old = side(hunk.oldFirst + count(before, "removed"), count(rows, "removed"));
  const next = side(hunk.newFirst + count(before, "added"), count(rows, "added"));
  return [`@@ -${old} +${next} @@${trailer ?? hunk.trailer}`, ...body];
}

/** The diff that `slices`, in order, make of `files`. */
export function renderDiff(files: readonly DiffFile[], slices: readonly DiffSlice[]): string {
  const lines: string[] = [];
  let file = -1;
  for (const slice of slices) {
    if (slice.file !== file) lines.push(...files[slice.file]!.header);
    file = slice.file;
    lines.push(...renderSlice(files[slice.file]!.hunks[slice.hunk]!, slice));
  }
  return `${lines.join("\n")}\n`;
}
