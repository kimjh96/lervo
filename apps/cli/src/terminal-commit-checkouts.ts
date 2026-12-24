// Which checkout a commit of a tool call runs in (ADR-0936). A command can commit in another
// checkout than its working directory's, with `cd` or `git -C`, and the project's rules govern the
// files taken there as well. A checkout belongs to the project its manifest names, as the
// knowledge store does, so a linked worktree and a second clone both count.
import { realpath } from "node:fs/promises";

import { loadProjectManifest } from "@lervo/project";

import { lookAtCheckout, type WrittenFile } from "./checkout-changed-files.js";
import type { CommittedElsewhere } from "./terminal-knowledge-session.js";
import { enclosingRepositoryRoot } from "./terminal-repository-root.js";

export type CommitPlace =
  /** The session's own checkout. */
  | { kind: "own" }
  /** Another checkout of the same project. */
  | { kind: "checkout"; root: string }
  /** No checkout of this project, so none of its rules govern the files. */
  | { kind: "ungoverned" }
  /** Not known before the command runs, such as a directory the same command makes. */
  | { kind: "unknown"; directory: string };

const projectOf = async (root: string) => (await loadProjectManifest(root)).projectId;

/** Where a commit runs that names `directory`, or none when it runs in its working directory. */
export async function commitPlace(
  executionRoot: string,
  directory: string | undefined,
): Promise<CommitPlace> {
  if (directory === undefined) return { kind: "own" };
  try {
    const root = await enclosingRepositoryRoot(await realpath(directory));
    if (root === null) return { kind: "ungoverned" };
    if (root === (await realpath(executionRoot))) return { kind: "own" };
    const [own, other] = await Promise.all([projectOf(executionRoot), projectOf(root)]);
    return own === other ? { kind: "checkout", root } : { kind: "ungoverned" };
  } catch {
    return { kind: "unknown", directory };
  }
}

/**
 * The files written in the directories a command committed in, since it was about to run; null when
 * one of them cannot be looked at. The session's own checkout is left to the look at it.
 */
export async function filesCommittedElsewhere(
  executionRoot: string,
  committed: CommittedElsewhere,
): Promise<WrittenFile[] | null> {
  const places = await Promise.all(
    committed.directories.map((directory) => commitPlace(executionRoot, directory)),
  );
  if (places.some(({ kind }) => kind === "unknown")) return null;
  const roots = new Set(places.flatMap((place) => (place.kind === "checkout" ? [place.root] : [])));
  const looks = await Promise.all(
    [...roots].map((root) => lookAtCheckout(root, new Date(committed.since))),
  );
  const files: WrittenFile[] = [];
  for (const { written } of looks) {
    if (written === null) return null;
    files.push(...written);
  }
  return files;
}
