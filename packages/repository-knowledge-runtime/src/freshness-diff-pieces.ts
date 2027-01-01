// ADR-0790: one changed path's unified diff, cut into pieces that each repeat the file header and
// keep the whole diff's line numbers: a hunk's old side counts lines of the old file and its new side
// lines of the new file. Pieces are evidence a reader reads, not patches applied one after another.
// Pieces are whole hunks while they fit; a hunk over the bound alone is cut between rows, where a
// row is a context line or the k-th removed line of a change with its k-th added line, so a removal
// never goes to a page without the line that replaced it.
import { parseDiff, renderDiff, type DiffSlice } from "./freshness-unified-diff.js";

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
  const pieces: DiffSlice[][] = [];
  let open: DiffSlice[] = [];
  const close = () => {
    if (open.length > 0) pieces.push(open);
    open = [];
  };
  /** Adds `slice` to the open piece when the piece still fits, else starts the next with it. */
  const place = (slice: DiffSlice) => {
    if (open.length > 0 && fits(renderDiff(files, [...open, slice]))) open.push(slice);
    else if (fits(renderDiff(files, [slice]))) {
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
        if (!fits(renderDiff(files, [{ ...slice, from, to }]))) return null;
        while (to < hunk.rows.length && fits(renderDiff(files, [{ ...slice, from, to: to + 1 }])))
          to += 1;
        // The hunk's last rows stay open, so the next hunk may join them.
        close();
        open = [{ ...slice, from, to }];
        from = to;
      }
    }
  close();
  return pieces.map((piece) => renderDiff(files, piece));
}
