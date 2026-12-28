import type {
  DocumentFreshnessSuspicion,
  DocumentFreshnessSuspicionEvidence,
} from "./document-freshness-suspicion.js";

/** Runs one Git command in the repository and returns its standard output. */
export type ResidentGit = (args: string[]) => Promise<string>;

/** The workspace package directories by package name, from the relation web of HEAD. */
export type PackageDirectories = ReadonlyMap<string, string>;

/** A node or path a reason names, as a repository path, or null when it names no path. */
function nodePath(node: string, packages: PackageDirectories): string | null {
  if (node.startsWith("command:")) return null;
  if (node.startsWith("package:")) return packages.get(node.slice("package:".length)) ?? null;
  const path = node.startsWith("path:") ? node.slice("path:".length) : node;
  return path === "" ? null : path;
}

/**
 * The repository paths whose change made a document suspect, reason by reason: a path target, and
 * a `via` that is a path or a package with a known directory (the changed path, the move
 * destination, the declaring document, the linked document's own target). The document itself is
 * no trigger. Null when any reason names no other path, such as a removed command or a package
 * HEAD no longer knows, because that reason's change cannot be found by path.
 */
export function suspicionTriggerPaths(
  suspicion: DocumentFreshnessSuspicion,
  packages: PackageDirectories,
): string[] | null {
  const paths = new Set<string>();
  for (const reason of suspicion.reasons) {
    // A removed command, or a package HEAD no longer knows, is no path a pathspec can find.
    if (reason.reason === "command_removed") return null;
    const via = reason.via === null ? null : nodePath(reason.via, packages);
    if (reason.via !== null && via === null) return null;
    const found = [nodePath(reason.target, packages), via].filter(
      (path): path is string => path !== null && path !== suspicion.documentPath,
    );
    if (found.length === 0) return null;
    for (const path of found) paths.add(path);
  }
  return [...paths].sort();
}

/**
 * The paths behind one reason without a trailing slash, or null when it names something no path
 * stands for. It reads no relation web, so a reason through a package names no path here.
 */
export function suspicionReasonPaths(
  documentPath: string,
  reason: DocumentFreshnessSuspicionEvidence,
): string[] | null {
  const paths = suspicionTriggerPaths(
    { documentPath, summary: false, reasons: [reason] },
    new Map(),
  );
  return paths?.map((path) => path.replace(/\/+$/u, "")) ?? null;
}

/** Where a pathspec names one path literally, so no character in it reads as a pattern. */
function literal(path: string): string {
  return `:(literal)${path}`;
}

/**
 * ADR-0716 section 4: a document the range changed was updated for its suspicion only when that
 * edit came at or after every change that made it suspect. The range holds many commits, so an
 * earlier edit, or one on a parallel line of history, saw none of the later change and leaves the
 * suspicion standing. A suspicion with any reason that names no path (a removed command) is
 * compared with every other path. A Git read that fails throws, so the caller records the range
 * as unchecked. The commit Lervo assembled for the knowledge store view (`assembledCommit`) sets a
 * document over the history at once, whenever its text was written, so it is no edit that saw the
 * change; the document's last edit in the history itself decides.
 */
export async function updatedAfterSuspicion(input: {
  git: ResidentGit;
  base: string;
  head: string;
  suspicion: DocumentFreshnessSuspicion;
  packages: PackageDirectories;
  assembledCommit: string | null;
}): Promise<boolean> {
  const { git, base, head, suspicion } = input;
  const document = suspicion.documentPath;
  const edits = await git([
    ...["rev-list", "--topo-order", "-2", `${base}..${head}`, "--"],
    literal(document),
  ]);
  const edit = edits
    .split("\n")
    .find((commit) => commit !== "" && commit !== input.assembledCommit);
  if (edit === undefined) return false;
  const named = suspicionTriggerPaths(suspicion, input.packages);
  const triggers =
    named === null ? [":(top)", `:(exclude,literal)${document}`] : named.map(literal);
  // Commits HEAD reaches but the edit does not: later ones, and ones on a parallel line.
  const later = (await git(["rev-list", "-1", `${edit}..${head}`, "--", ...triggers])).trim();
  return later === "";
}
