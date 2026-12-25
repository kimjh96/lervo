// The checkouts of one turn. A turn may start in one checkout and end in another, such as a
// worktree it made. Its prompt prepared a snapshot only in the first, so the turn end finds that one
// by the turn's observation, and reads how the other stood when the turn began from Git and from
// when its files were last written.
import { lstat } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { commitFileHashes } from "./terminal-commit-file-hashes.js";
import {
  readPreparedRepositorySnapshot,
  type PreparedRepositorySnapshot,
} from "./terminal-prepared-snapshot.js";
import { headBeforeTurn } from "./terminal-turn-authored-files.js";
import { turnGit } from "./terminal-turn-git.js";

/** How a checkout stood when the turn began, as far as the turn's candidate paths need it. */
export interface CheckoutBeforeTurn {
  /** The commit it was on; null outside Git. */
  head: string | null;
  /** The hash of each file; a path without one was not there. */
  files: Readonly<Record<string, string>>;
}

/** The reflog does not say which commit a checkout was on when the turn began. */
export class TurnStartUnknownError extends Error {
  constructor(root: string) {
    super(`The commit ${root} was on when the turn began is unknown.`);
    this.name = "TurnStartUnknownError";
  }
}

export function preparedCheckout(
  prepared: Pick<PreparedRepositorySnapshot, "files" | "commits">,
): CheckoutBeforeTurn {
  return { head: Object.values(prepared.commits ?? {})[0] ?? null, files: prepared.files };
}

/** The same Lervo project in every checkout of the repository, `executionRoot` included. */
export async function repositoryCheckouts(
  executionRoot: string,
  deadlineAt: number | undefined,
): Promise<string[]> {
  const listed = await turnGit(
    executionRoot,
    ["worktree", "list", "--porcelain", "-z"],
    deadlineAt,
  );
  // The Lervo project may sit below the Git top level.
  const prefix = await turnGit(executionRoot, ["rev-parse", "--show-prefix"], deadlineAt);
  return listed
    .split("\0")
    .filter((field) => field.startsWith("worktree "))
    .map((field) => resolve(field.slice("worktree ".length), prefix.trim()));
}

/** The checkout whose prompt prepared the turn, with its snapshot; null when none still holds it. */
export async function preparingCheckout(
  executionRoot: string,
  observationId: string,
  deadlineAt: number | undefined,
): Promise<{ root: string; prepared: PreparedRepositorySnapshot } | null> {
  const checkouts = await repositoryCheckouts(executionRoot, deadlineAt);
  const found = await Promise.all(
    checkouts.map(async (root) => ({
      root,
      // A snapshot that cannot be read or validated is as good as gone.
      prepared: await readPreparedRepositorySnapshot(root, observationId).catch(() => null),
    })),
  );
  for (const { root, prepared } of found) if (prepared !== null) return { root, prepared };
  return null;
}

/**
 * Whether `path` may have been written, replaced, or removed since `since`. A file's change time
 * tells the first two; a removal changes its directory, or the nearest one still there.
 */
async function touchedSince(root: string, path: string, since: Date): Promise<boolean> {
  for (let at = resolve(root, path); ; at = dirname(at)) {
    const stats = await lstat(at).catch(() => null);
    if (stats !== null) return stats.ctimeMs >= since.getTime();
    if (at === root || at === dirname(at)) return true;
  }
}

/**
 * How a checkout no prompt prepared stood when the turn began, for `candidates`: a path untouched
 * since then held `current`'s bytes, and any other held those of the commit HEAD was on. So a file
 * left uncommitted before the turn and edited again in it reads as the turn's, as it should. Throws
 * `TurnStartUnknownError` when the reflog does not say where HEAD was.
 */
export async function unpreparedCheckout(input: {
  root: string;
  turnStartedAt: Date;
  candidates: readonly string[];
  current: Readonly<Record<string, string>>;
  deadlineAt: number | undefined;
}): Promise<CheckoutBeforeTurn> {
  const { root, turnStartedAt, candidates, current, deadlineAt } = input;
  const head = await headBeforeTurn(root, turnStartedAt, deadlineAt);
  if (head === null) throw new TurnStartUnknownError(root);
  const files: Record<string, string> = {};
  const touched: string[] = [];
  for (const path of candidates)
    if (await touchedSince(root, path, turnStartedAt)) touched.push(path);
    else if (current[path] !== undefined) files[path] = current[path];
  return {
    head,
    files: {
      ...files,
      ...(await commitFileHashes({ root, commit: head, paths: touched, deadlineAt })),
    },
  };
}
