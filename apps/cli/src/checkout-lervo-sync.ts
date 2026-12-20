// One `.lervo/` source for a project whose `.lervo/` is not in the repository (pli_9e6e6b8f, review
// of #1902): its main checkout and each conversation worktree that carries a copy of it.
import { createHash, randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { isLervoCheckoutLocal } from "@lervo/project";
import { isSqliteLockContention } from "@lervo/sqlite-connection";

import { withPrivateFileLock } from "./private-file-lock.js";
import { GitRunError, runGit } from "./workspace-base-git.js";

const GIT_TIMEOUT_MS = 10_000;
const GIT_OPTIONS = {
  timeout: GIT_TIMEOUT_MS,
  unset: ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"],
};
/** Paths per `git check-ignore` call, well under any platform's argument limit. */
const CHECK_BATCH = 200;

/** The copy's record, in the worktree's own `.lervo/state/`, which its `.gitignore` hides. */
export const CHECKOUT_LERVO_RECORD = ".lervo/state/checkout-lervo.json";
/** Where the main checkout keeps the bytes a worktree replaced or removed, one per path. */
export const CHECKOUT_LERVO_PREVIOUS = ".lervo/state/checkout-lervo/previous";
/**
 * The one sync at a time of a main checkout's `.lervo/`, beside the kept bytes. Each sync reads
 * both sides, compares them with its record and writes; two that overlap, from two worktrees or
 * two commands in one, would each act on what the other is replacing (review of #1902).
 */
export const CHECKOUT_LERVO_SYNC_LOCK = ".lervo/state/checkout-lervo/sync";
/** How long a sync waits for another sync of the same main checkout before it fails. */
const SYNC_LOCK_WAIT_MS = 5_000;
/** The worktree's own `.gitignore` ignores its whole `.lervo/`; it is never shared. */
export const CHECKOUT_LERVO_IGNORE = ".lervo/.gitignore";
/** The worktree's own files: its ignore file and this record. */
const CHECKOUT_OWN = new Set([CHECKOUT_LERVO_IGNORE, CHECKOUT_LERVO_RECORD]);

export interface CheckoutLervoRecord {
  schemaVersion: 1;
  repositoryRoot: string;
  /** Each shared file as both sides last held it: its path to the SHA-256 of its bytes. */
  files: Record<string, string>;
  /** Paths both sides changed since they last matched; neither is written until one matches. */
  conflicts: string[];
  /** The last sync that failed, kept until a command reports it. */
  failure: { at: string; message: string } | null;
}

export interface CheckoutLervoSync {
  repositoryRoot: string;
  /** Written or removed in the worktree, from the main checkout. */
  toCheckout: string[];
  /** Written or removed in the main checkout, from the worktree; their earlier bytes are kept. */
  toRepository: string[];
  conflicts: string[];
  /** The failure an earlier sync recorded, such as one after a turn, which this sync clears. */
  earlierFailure: CheckoutLervoRecord["failure"];
}

async function digestOf(path: string): Promise<string | null> {
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  });
  if (entry === null) return null;
  if (!entry.isFile()) throw new Error(`${path} is not a regular file, so Lervo cannot share it.`);
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

function lines(output: string): string[] {
  return output.split("\0").filter((path) => path !== "");
}

/**
 * The main checkout's files under `.lervo/` that Git neither tracks nor ignores, without its own
 * events, content, and state, which a main checkout with no `.lervo/.gitignore` does not ignore.
 */
export async function repositoryLervoSources(repositoryRoot: string): Promise<string[]> {
  const listed = await runGit(
    repositoryRoot,
    ["ls-files", "-z", "--others", "--exclude-standard", "--", ".lervo"],
    { ...GIT_OPTIONS, raw: true },
  );
  return lines(listed).filter(
    (path) => path !== CHECKOUT_LERVO_IGNORE && !isLervoCheckoutLocal(path),
  );
}

/** The paths among `paths` the main checkout's ignore rules ignore; they need not exist. */
async function ignoredByRepository(repositoryRoot: string, paths: string[]): Promise<Set<string>> {
  const ignored = new Set<string>();
  for (let start = 0; start < paths.length; start += CHECK_BATCH) {
    const batch = paths.slice(start, start + CHECK_BATCH);
    const output = await runGit(
      repositoryRoot,
      ["check-ignore", "--no-index", "--", ...batch],
      GIT_OPTIONS,
    ).catch((error: unknown) => {
      // Exit 1: none of the paths is ignored.
      if (error instanceof GitRunError && error.code === 1) return "";
      throw error;
    });
    for (const path of output.split("\n")) if (path !== "") ignored.add(path);
  }
  return ignored;
}

/**
 * The worktree's files under `.lervo/` that the main checkout may share: not tracked by the
 * worktree's branch, not one checkout's own (`isLervoCheckoutLocal`), and not in a directory the
 * main checkout ignores whole; neither directory is read. `withoutIgnored` drops the rest of what
 * the main checkout ignores.
 */
async function checkoutLervoCandidates(
  repositoryRoot: string,
  workspacePath: string,
): Promise<string[]> {
  const [ignoredListing, trackedListing] = await Promise.all([
    runGit(
      repositoryRoot,
      [
        "ls-files",
        "-z",
        "--others",
        "--ignored",
        "--exclude-standard",
        "--directory",
        "--",
        ".lervo",
      ],
      { ...GIT_OPTIONS, raw: true },
    ),
    runGit(workspacePath, ["ls-files", "-z", "--", ".lervo"], { ...GIT_OPTIONS, raw: true }),
  ]);
  const ignored = new Set(lines(ignoredListing));
  const tracked = new Set(lines(trackedListing));
  const found: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    const entries = await readdir(resolve(workspacePath, directory), { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      },
    );
    for (const entry of entries) {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!ignored.has(`${path}/`) && !isLervoCheckoutLocal(`${path}/`)) await walk(path);
      } else if (
        !ignored.has(path) &&
        !tracked.has(path) &&
        !CHECKOUT_OWN.has(path) &&
        !isLervoCheckoutLocal(path)
      )
        found.push(path);
    }
  };
  await walk(".lervo");
  return found;
}

/** `found` without the paths the main checkout ignores; `shared` paths are known not to be. */
async function withoutIgnored(
  repositoryRoot: string,
  found: string[],
  shared: ReadonlySet<string>,
): Promise<string[]> {
  const ignored = await ignoredByRepository(
    repositoryRoot,
    found.filter((path) => !shared.has(path)),
  );
  return found.filter((path) => !ignored.has(path));
}

/** Each path's SHA-256 on both sides, read `CHECK_BATCH` paths at a time. */
async function digestsOf(
  repositoryRoot: string,
  workspacePath: string,
  paths: string[],
): Promise<Array<{ ours: string | null; theirs: string | null }>> {
  const digests: Array<{ ours: string | null; theirs: string | null }> = [];
  for (let start = 0; start < paths.length; start += CHECK_BATCH)
    digests.push(
      ...(await Promise.all(
        paths.slice(start, start + CHECK_BATCH).map(async (path) => {
          const [ours, theirs] = await Promise.all([
            digestOf(resolve(workspacePath, path)),
            digestOf(resolve(repositoryRoot, path)),
          ]);
          return { ours, theirs };
        }),
      )),
    );
  return digests;
}

/** Where a write is staged in each checkout, under `.lervo/state/`, which neither side shares. */
const CHECKOUT_LERVO_STAGING = ".lervo/state/checkout-lervo/staging";

/**
 * Writes `from`'s bytes at `to` in the checkout at `root` whole: staged in that checkout's state and
 * renamed into place, so a reader sees the earlier bytes or these, never a part, and a write cut
 * short leaves nothing a sync would share.
 */
async function place(root: string, from: string, to: string): Promise<void> {
  const staging = resolve(root, CHECKOUT_LERVO_STAGING);
  await Promise.all([mkdir(dirname(to), { recursive: true }), mkdir(staging, { recursive: true })]);
  const temporary = resolve(staging, `${process.pid}.${randomUUID()}`);
  try {
    await copyFile(from, temporary);
    await rename(temporary, to);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * Keeps the main checkout's bytes before a worktree replaces or removes them. One copy per path:
 * a later change keeps the bytes it replaced in place of the earlier copy.
 */
async function keepPrevious(repositoryRoot: string, path: string): Promise<void> {
  await place(
    repositoryRoot,
    resolve(repositoryRoot, path),
    resolve(repositoryRoot, CHECKOUT_LERVO_PREVIOUS, path.slice(".lervo/".length)),
  );
}

export async function readCheckoutLervoRecord(
  workspacePath: string,
): Promise<CheckoutLervoRecord | null> {
  const bytes = await readFile(resolve(workspacePath, CHECKOUT_LERVO_RECORD), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
      throw error;
    },
  );
  return bytes === null ? null : (JSON.parse(bytes) as CheckoutLervoRecord);
}

export async function writeCheckoutLervoRecord(
  workspacePath: string,
  record: CheckoutLervoRecord,
): Promise<void> {
  const path = resolve(workspacePath, CHECKOUT_LERVO_RECORD);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`);
  await rename(temporary, path);
}

/**
 * Brings the worktree's copy and the main checkout's `.lervo/` to one state, as a commit and a
 * merge would for a project that commits it. Each file is compared with the bytes both sides last
 * held: the side that did not change takes the other's bytes or removal, the main checkout's
 * earlier bytes kept under `CHECKOUT_LERVO_PREVIOUS`; a file both sides changed is a conflict, and
 * neither side is written until one matches the other. A worktree with no record gets an empty
 * one, so its first sync copies the main checkout's files in. One sync of a main checkout runs at a
 * time; one that waits for another longer than `SYNC_LOCK_WAIT_MS` fails and says so.
 */
export async function syncCheckoutLervo(
  repositoryRoot: string,
  workspacePath: string,
  now: () => Date = () => new Date(),
): Promise<CheckoutLervoSync> {
  try {
    return await withPrivateFileLock(
      resolve(repositoryRoot, CHECKOUT_LERVO_SYNC_LOCK),
      () => syncCheckoutLervoHeld(repositoryRoot, workspacePath, now),
      { waitMs: SYNC_LOCK_WAIT_MS },
    );
  } catch (error) {
    if (!isSqliteLockContention(error)) throw error;
    const message = `Another sync of ${repositoryRoot}/.lervo/ held it for ${SYNC_LOCK_WAIT_MS / 1000}s.`;
    await recordFailure(workspacePath, repositoryRoot, now, message);
    throw new Error(message, { cause: error });
  }
}

/** Keeps a sync's failure in the worktree's record until a command reports it. */
async function recordFailure(
  workspacePath: string,
  repositoryRoot: string,
  now: () => Date,
  message: string,
): Promise<void> {
  const record = (await readCheckoutLervoRecord(workspacePath).catch(() => null)) ?? {
    schemaVersion: 1,
    repositoryRoot,
    files: {},
    conflicts: [],
    failure: null,
  };
  await writeCheckoutLervoRecord(workspacePath, {
    ...record,
    failure: { at: now().toISOString(), message },
  }).catch(() => undefined);
}

/** `syncCheckoutLervo` while it holds the main checkout's sync lock. */
async function syncCheckoutLervoHeld(
  repositoryRoot: string,
  workspacePath: string,
  now: () => Date,
): Promise<CheckoutLervoSync> {
  const record: CheckoutLervoRecord = (await readCheckoutLervoRecord(workspacePath)) ?? {
    schemaVersion: 1,
    repositoryRoot,
    files: {},
    conflicts: [],
    failure: null,
  };
  try {
    const [main, found] = await Promise.all([
      repositoryLervoSources(repositoryRoot),
      checkoutLervoCandidates(repositoryRoot, workspacePath),
    ]);
    // `main` leaves out a checkout's own paths, but a record an earlier sync wrote may name one;
    // it is not shared again.
    const recorded = Object.keys(record.files).filter((path) => !isLervoCheckoutLocal(path));
    const known = new Set([...main, ...recorded]);
    const local = await withoutIgnored(repositoryRoot, found, known);
    const sync: CheckoutLervoSync = {
      repositoryRoot,
      toCheckout: [],
      toRepository: [],
      conflicts: [],
      earlierFailure: record.failure,
    };
    const files: Record<string, string> = {};
    const paths = [...new Set([...known, ...local])].sort();
    const digests = await digestsOf(repositoryRoot, workspacePath, paths);
    for (const [index, path] of paths.entries()) {
      const base = record.files[path] ?? null;
      const inRepository = resolve(repositoryRoot, path);
      const inCheckout = resolve(workspacePath, path);
      const { ours, theirs } = digests[index]!;
      let agreed: string | null;
      if (ours === theirs) agreed = theirs;
      else if (ours === base) {
        if (theirs === null) await rm(inCheckout);
        else await place(workspacePath, inRepository, inCheckout);
        sync.toCheckout.push(path);
        agreed = theirs;
      } else if (theirs === base) {
        if (theirs !== null) await keepPrevious(repositoryRoot, path);
        if (ours === null) await rm(inRepository);
        else await place(repositoryRoot, inCheckout, inRepository);
        sync.toRepository.push(path);
        agreed = ours;
      } else {
        sync.conflicts.push(path);
        agreed = base;
      }
      if (agreed !== null) files[path] = agreed;
    }
    await writeCheckoutLervoRecord(workspacePath, {
      ...record,
      repositoryRoot,
      files,
      conflicts: sync.conflicts,
      failure: null,
    });
    return sync;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await recordFailure(workspacePath, repositoryRoot, now, message);
    throw error;
  }
}
