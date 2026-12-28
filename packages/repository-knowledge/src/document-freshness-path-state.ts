import { residentGit } from "./document-freshness-resident-git.js";
import { canonicalJson, sha256 } from "./integrity.js";

/**
 * ADR-1064: what a file or a whole directory holds, as one digest of its paths and Git blobs. The
 * digest of a working tree equals the digest of the commit that holds the same content, on any
 * branch and in any worktree, so a confirmation made before a commit is found again after it lands.
 */
export interface DocumentFreshnessPathState {
  /** Repository path without a trailing slash. */
  path: string;
  /** `sha256` over every file at or below `path`, sorted; a path that holds nothing has one too. */
  state: string;
}

/** Keeps one command's arguments far below what the operating system accepts. */
const PATHS_PER_COMMAND = 256;

/** Whether `path` is `parent` or lies below it. */
export function documentFreshnessPathWithin(path: string, parent: string): boolean {
  return path === parent || path.startsWith(`${parent}/`);
}

function states(
  paths: readonly string[],
  blobs: ReadonlyMap<string, string>,
): DocumentFreshnessPathState[] {
  const files = [...blobs].sort(([left], [right]) => (left < right ? -1 : 1));
  return paths.map((path) => ({
    path,
    state: sha256(canonicalJson(files.filter(([file]) => documentFreshnessPathWithin(file, path)))),
  }));
}

/** `<mode> [<type>] <blob>[ <stage>]\t<path>` records, as `ls-files -s` and `ls-tree` print them. */
function blobsOf(output: string, blobField: number): Map<string, string> {
  const blobs = new Map<string, string>();
  for (const record of output.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    blobs.set(record.slice(tab + 1), record.slice(0, tab).split(" ")[blobField]!);
  }
  return blobs;
}

/** What each path holds in the working tree: tracked, changed, and new files that are not ignored. */
export async function workingPathStates(
  root: string,
  paths: readonly string[],
): Promise<DocumentFreshnessPathState[]> {
  if (paths.length === 0) return [];
  // Each path names exactly itself, never a pattern.
  const list = async (...options: string[]) =>
    residentGit(root, ["--literal-pathspecs", "ls-files", "-z", ...options, "--", ...paths]);
  const blobs = blobsOf(await list("--stage"), 1);
  const deleted = new Set((await list("--deleted")).split("\0").filter(Boolean));
  const written = [
    ...new Set((await list("--modified", "--others", "--exclude-standard")).split("\0")),
  ].filter((path) => path !== "" && !deleted.has(path));
  for (const path of deleted) blobs.delete(path);
  if (written.length > 0) {
    // A name with a line break cannot be one line of the input, so its state stays unknown.
    if (written.some((path) => path.includes("\n")))
      throw new Error("A changed path holds a line break.");
    const hashes = (
      await residentGit(root, ["hash-object", "--stdin-paths"], `${written.join("\n")}\n`)
    ).split("\n");
    written.forEach((path, index) => blobs.set(path, hashes[index]!));
  }
  return states(paths, blobs);
}

/** What each path holds in `revision`. */
export async function committedPathStates(
  root: string,
  revision: string,
  paths: readonly string[],
): Promise<DocumentFreshnessPathState[]> {
  const held: DocumentFreshnessPathState[] = [];
  for (let start = 0; start < paths.length; start += PATHS_PER_COMMAND) {
    const some = paths.slice(start, start + PATHS_PER_COMMAND);
    const listing = await residentGit(root, ["ls-tree", "-r", "-z", revision, "--", ...some]);
    held.push(...states(some, blobsOf(listing, 2)));
  }
  return held;
}
