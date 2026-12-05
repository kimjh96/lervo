import type { DocumentFreshnessSuspicion } from "./document-freshness-suspicion.js";

/** Runs one Git command in the repository and returns its standard output. */
export type ResidentGit = (args: string[]) => Promise<string>;

/**
 * The repository paths whose change made a document suspect: a path target, and a `via` that is a
 * path (the changed path, the move destination, the declaring document, a package directory). A
 * package or command node is no path; a suspicion that names none returns an empty list.
 */
export function suspicionTriggerPaths(suspicion: DocumentFreshnessSuspicion): string[] {
  const paths = new Set<string>();
  for (const reason of suspicion.reasons) {
    if (reason.target.startsWith("path:")) paths.add(reason.target.slice("path:".length));
    if (reason.via !== null && !/^(?:package|command):/u.test(reason.via)) paths.add(reason.via);
  }
  paths.delete("");
  paths.delete(suspicion.documentPath);
  return [...paths].sort();
}

/** Where a pathspec names one path literally, so no character in it reads as a pattern. */
function literal(path: string): string {
  return `:(literal)${path}`;
}

/**
 * ADR-0716 section 4: a document the range changed was updated for its suspicion only when that
 * edit came at or after every change that made it suspect. The range holds many commits, so an
 * earlier edit, or one on a parallel line of history, saw none of the later change and leaves the
 * suspicion standing. A suspicion that names no path (a removed command) is compared with every
 * other path. A Git read that fails throws, so the caller records the range as unchecked.
 */
export async function updatedAfterSuspicion(input: {
  git: ResidentGit;
  base: string;
  head: string;
  suspicion: DocumentFreshnessSuspicion;
}): Promise<boolean> {
  const { git, base, head, suspicion } = input;
  const document = suspicion.documentPath;
  const edit = (
    await git(["rev-list", "--topo-order", "-1", `${base}..${head}`, "--", literal(document)])
  ).trim();
  if (edit === "") return false;
  const named = suspicionTriggerPaths(suspicion);
  const triggers =
    named.length > 0 ? named.map(literal) : [":(top)", `:(exclude,literal)${document}`];
  // Commits HEAD reaches but the edit does not: later ones, and ones on a parallel line.
  const later = (await git(["rev-list", "-1", `${edit}..${head}`, "--", ...triggers])).trim();
  return later === "";
}
