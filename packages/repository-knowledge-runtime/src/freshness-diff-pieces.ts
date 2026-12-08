// ADR-0790: one changed path's unified diff, cut into pieces that each repeat the file header and
// keep the whole diff's line numbers: a hunk's old side counts lines of the old file and its new side
// lines of the new file. Pieces are evidence a reader reads, not patches applied one after another.
// Pieces are whole hunks while they fit; a hunk over the bound alone is cut between rows, where a
// row is a context line or the k-th removed line of a change with its k-th added line, so a removal
// never goes to a page without the line that replaced it.

/** A context line, or the removed and added lines that one position of a change replaces. */
type Row =
  | { kind: "context"; line: string }
  | { kind: "change"; removed: string | null; added: string | null };

interface Hunk {
  /** The one-based first old and new line the hunk covers, even when a side covers none. */
  oldFirst: number;
  newFirst: number;
  /** What follows the second `@@` of the header, such as the enclosing function. */
  trailer: string;
  rows: Row[];
}

interface DiffFile {
  header: string[];
  hunks: Hunk[];
}

/** One run of rows of one hunk of one file. */
interface Slice {
  file: number;
  hunk: number;
  from: number;
  to: number;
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
function parseDiff(diff: string): DiffFile[] | null {
  const reader = new DiffReader();
  const lines = (diff.endsWith("\n") ? diff.slice(0, -1) : diff).split("\n");
  for (const line of lines) if (!reader.read(line)) return null;
  return reader.finish();
}

/** The lines of `count` a side covers from `first`, as a hunk header writes them. */
const side = (first: number, count: number) => `${count === 0 ? first - 1 : first},${count}`;

/** One hunk's rows `from` to `to`, with the header those rows alone have. */
function renderSlice(hunk: Hunk, from: number, to: number): string[] {
  const covers = (row: Row, which: "removed" | "added") =>
    row.kind === "context" || row[which] !== null ? 1 : 0;
  const count = (rows: readonly Row[], which: "removed" | "added") =>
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
  return [`@@ -${old} +${next} @@${hunk.trailer}`, ...body];
}

/** The diff that `slices`, in order, make of `files`. */
function render(files: readonly DiffFile[], slices: readonly Slice[]): string {
  const lines: string[] = [];
  let file = -1;
  for (const slice of slices) {
    if (slice.file !== file) lines.push(...files[slice.file]!.header);
    file = slice.file;
    lines.push(...renderSlice(files[slice.file]!.hunks[slice.hunk]!, slice.from, slice.to));
  }
  return `${lines.join("\n")}\n`;
}

/**
 * `diff` cut into pieces in diff order, each the largest `fits` accepts: whole hunks while they
 * fit, and a hunk that does not fit alone cut between rows. Null when the diff has no hunk, or one
 * row does not fit alone.
 */
export function freshnessDiffPieces(
  diff: string,
  fits: (piece: string) => boolean,
): string[] | null {
  const files = parseDiff(diff);
  if (files === null) return null;
  const pieces: Slice[][] = [];
  let open: Slice[] = [];
  const close = () => {
    if (open.length > 0) pieces.push(open);
    open = [];
  };
  /** Adds `slice` to the open piece when the piece still fits, else starts the next with it. */
  const place = (slice: Slice) => {
    if (open.length > 0 && fits(render(files, [...open, slice]))) open.push(slice);
    else if (fits(render(files, [slice]))) {
      close();
      open = [slice];
    } else return false;
    return true;
  };
  for (const [fileIndex, file] of files.entries())
    for (const [hunkIndex, hunk] of file.hunks.entries()) {
      const slice = { file: fileIndex, hunk: hunkIndex, from: 0, to: hunk.rows.length };
      if (place(slice)) continue;
      for (let from = 0; from < hunk.rows.length;) {
        let to = from + 1;
        if (!fits(render(files, [{ ...slice, from, to }]))) return null;
        while (to < hunk.rows.length && fits(render(files, [{ ...slice, from, to: to + 1 }])))
          to += 1;
        // The hunk's last rows stay open, so the next hunk may join them.
        close();
        open = [{ ...slice, from, to }];
        from = to;
      }
    }
  close();
  return pieces.map((piece) => render(files, piece));
}
