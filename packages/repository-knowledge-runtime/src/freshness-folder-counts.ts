// The changed files below a folder, counted by subfolder (ADR-1134).
import { inOneOrder } from "@lervo/name-order-contract";

import type { FreshnessChangedFile } from "./freshness-document-file-names.js";

/** The most bytes a list takes: every page of a split request repeats it. */
const MAXIMUM_LISTING_BYTES = 3 * 1024;
type FreshnessChangeKind = "added" | "deleted" | "moved" | "modified";
const KINDS: readonly FreshnessChangeKind[] = ["added", "deleted", "moved", "modified"];

/** Changed files by kind, with the deepest folder that every moved one of them left. */
interface Changes extends Record<FreshnessChangeKind, number> {
  movedFrom: string | null;
}

/** The changed files at or below one folder. */
interface Folder {
  path: string;
  counts: Changes;
  direct: Changes;
  folders: Map<string, Folder>;
}

const none = (): Changes => ({ added: 0, deleted: 0, moved: 0, modified: 0, movedFrom: null });
const total = (counts: Changes) => KINDS.reduce((sum, kind) => sum + counts[kind], 0);
const emptyFolder = (path: string): Folder => ({
  path,
  counts: none(),
  direct: none(),
  folders: new Map(),
});

/** What became of a file, by its status in `git diff --name-status`. */
export function freshnessChangeKind(status: string): FreshnessChangeKind {
  if (status.startsWith("R")) return "moved";
  if (status === "D") return "deleted";
  return status === "A" || status.startsWith("C") ? "added" : "modified";
}

/** The deepest folder above both `folder` and `path`, which may be the repository's own, "". */
function sharedFolder(folder: string | null, path: string): string {
  const above = path.split("/").slice(0, -1);
  if (folder === null) return above.join("/");
  const names = folder.split("/");
  const differs = names.findIndex((name, index) => name !== above[index]);
  return names.slice(0, differs === -1 ? names.length : differs).join("/");
}

function countChange(changes: Changes, file: FreshnessChangedFile): void {
  const kind = freshnessChangeKind(file.status);
  changes[kind] += 1;
  if (kind === "moved") changes.movedFrom = sharedFolder(changes.movedFrom, file.path);
}

function folderTree(root: string, files: readonly FreshnessChangedFile[]): Folder {
  const top = emptyFolder(root);
  for (const file of files) {
    const path = file.renamedTo ?? file.path;
    // A file that moved out of the folder is told at the place it left.
    const below = (path.startsWith(`${root}/`) ? path : file.path).slice(root.length + 1);
    let folder = top;
    countChange(folder.counts, file);
    for (const name of below.split("/").slice(0, -1)) {
      const next = folder.folders.get(name) ?? emptyFolder(`${folder.path}/${name}`);
      folder.folders.set(name, next);
      folder = next;
      countChange(folder.counts, file);
    }
    countChange(folder.direct, file);
  }
  return top;
}

interface Line {
  folder: Folder;
  /** Only the files directly in the folder, because its subfolders have lines of their own. */
  split: boolean;
}

/**
 * The changed files below `path`, counted by subfolder, in at most `MAXIMUM_LISTING_BYTES`. The
 * subfolder with the most of them is split into its own while the list has room. `before` and
 * `after` hold every folder below `path` at the two revisions, so a new or removed one is told.
 */
export function freshnessDirectoryListing(input: {
  path: string;
  files: readonly FreshnessChangedFile[];
  before: ReadonlySet<string>;
  after: ReadonlySet<string>;
}): string[] {
  const text = ({ folder, split }: Line) => {
    const counts = split ? folder.direct : folder.counts;
    const { movedFrom } = counts;
    // A move below one folder says nothing of another place.
    const left =
      movedFrom === null || movedFrom === "" || movedFrom === folder.path
        ? ""
        : ` from ${movedFrom}/${input.after.has(movedFrom) ? "" : " (gone)"}`;
    const kinds = KINDS.filter((kind) => counts[kind] > 0).map(
      (kind) => `${counts[kind]} ${kind}${kind === "moved" ? left : ""}`,
    );
    const state =
      folder.path === input.path || input.before.has(folder.path) === input.after.has(folder.path)
        ? ""
        : input.after.has(folder.path)
          ? "new folder, "
          : "folder removed, ";
    return `${folder.path}/${split ? " (directly in it)" : ""}: ${state}${kinds.join(", ")}`;
  };
  const bytes = (lines: readonly Line[]) =>
    lines.reduce((sum, line) => sum + Buffer.byteLength(text(line)) + 1, 0);
  const divided = (folder: Folder): Line[] => [
    ...(total(folder.direct) === 0 ? [] : [{ folder, split: true }]),
    ...[...folder.folders.values()].map((below) => ({ folder: below, split: false })),
  ];
  let lines = divided(folderTree(input.path, input.files));
  const whole = new Set<Folder>();
  // A list over the bound already is not split further: only a longer one could come of it.
  while (bytes(lines) <= MAXIMUM_LISTING_BYTES) {
    const [largest] = lines
      .filter(({ folder, split }) => !split && folder.folders.size > 0 && !whole.has(folder))
      .sort((left, right) => total(right.folder.counts) - total(left.folder.counts));
    if (largest === undefined) break;
    const next = lines.flatMap((line) => (line === largest ? divided(line.folder) : [line]));
    if (bytes(next) <= MAXIMUM_LISTING_BYTES) lines = next;
    else whole.add(largest.folder);
  }
  lines.sort((left, right) => inOneOrder(left.folder.path, right.folder.path));
  // Only a folder with very many subfolders is over the bound here: the largest changes stay.
  const size = ({ folder, split }: Line) => total(split ? folder.direct : folder.counts);
  const left = new Set<Line>();
  let listed = bytes(lines);
  for (const smallest of [...lines].sort((one, other) => size(one) - size(other))) {
    if (listed <= MAXIMUM_LISTING_BYTES || left.size === lines.length - 1) break;
    listed -= bytes([smallest]);
    left.add(smallest);
  }
  return [
    ...lines.filter((line) => !left.has(line)).map(text),
    ...(left.size === 0 ? [] : [`and changes in ${left.size} more places below ${input.path}/`]),
  ];
}
