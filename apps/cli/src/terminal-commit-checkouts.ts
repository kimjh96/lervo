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

/** What a look at the directories a command committed in found, and where it could not look. */
export interface CommittedElsewhereLook {
  files: WrittenFile[];
  /** The directories that could not be looked at, such as a checkout that is gone. */
  unseen: string[];
}

/**
 * The files written in the directories a command committed in, since it was about to run. Each
 * directory is looked at on its own, so one that is gone hides nothing found in another. The
 * session's own checkout is left to the look at it.
 */
export async function filesCommittedElsewhere(
  executionRoot: string,
  committed: CommittedElsewhere,
): Promise<CommittedElsewhereLook> {
  const files: WrittenFile[] = [];
  const unseen: string[] = [];
  const directoriesByRoot = new Map<string, string[]>();
  const places = await Promise.all(
    committed.directories.map(
      async (directory) => [directory, await commitPlace(executionRoot, directory)] as const,
    ),
  );
  for (const [directory, place] of places)
    if (place.kind === "unknown") unseen.push(directory);
    else if (place.kind === "checkout")
      directoriesByRoot.set(place.root, [...(directoriesByRoot.get(place.root) ?? []), directory]);
  const looks = await Promise.all(
    [...directoriesByRoot].map(
      async ([root, directories]) =>
        [directories, (await lookAtCheckout(root, new Date(committed.since))).written] as const,
    ),
  );
  for (const [directories, written] of looks)
    if (written === null) unseen.push(...directories);
    else files.push(...written);
  return { files, unseen };
}
