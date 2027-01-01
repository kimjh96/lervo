import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { promisify } from "node:util";

import { resolveProjectPaths } from "@lervo/project";

import { CONVERGENCE_DELEGATION_PATH } from "./delegation-contract.js";
import { replacePrivateFile } from "./private-file-replace.js";

const execute = promisify(execFile);
const IGNORE_PATH = ".lervo/.gitignore";
/** The `.lervo/.gitignore` line, relative to `.lervo/`, that keeps the delegation host-local. */
const IGNORE_LINE = "knowledge/convergence-delegation.json";
/**
 * The subject of the commit older Lervo versions made to untrack the delegation. Lervo makes none
 * now (ADR-0708), but a checkout can still pull one.
 */
const DELEGATION_TRACKING_COMMIT_SUBJECT = "chore: keep the convergence delegation host-local";

const OWNER_ONLY_FILE_MODE = 0o600;
const PERMISSION_BITS = 0o777;
const MIRROR_NAME = "convergence-delegation.json";

function mirrorPath(root: string): string {
  return resolve(resolveProjectPaths(root).knowledgeState, MIRROR_NAME);
}

/** The untracking commit whose deletion this host already restored, so it restores once. */
function restoredMarkerPath(root: string): string {
  return resolve(resolveProjectPaths(root).state, "knowledge", "convergence-delegation.restored");
}

const mirrored = new Map<string, string>();

/**
 * The last delegation this host read, kept under `.lervo/state`. Where an older Lervo untracked
 * the delegation with a commit (ADR-0610), pulling that commit makes Git delete the file in every
 * other checkout; the loader then restores this copy, so no host loses its delegation. It is
 * replaced whole: a process killed here must not leave a part of it to be restored.
 */
export async function mirrorConvergenceDelegation(
  root: string,
  bytes: Uint8Array,
  contentHash: string,
): Promise<void> {
  if (mirrored.get(root) === contentHash && existsSync(mirrorPath(root))) return;
  // Each short process reads the delegation too; the copy an earlier one left is not written again.
  if (await holdsBytes(mirrorPath(root), bytes)) {
    mirrored.set(root, contentHash);
    return;
  }
  const { repositoryRoot, knowledgeState } = resolveProjectPaths(root);
  await replacePrivateFile(
    repositoryRoot,
    relative(repositoryRoot, knowledgeState),
    MIRROR_NAME,
    bytes,
  );
  mirrored.set(root, contentHash);
}

/** Whether an owner-only regular file already holds these bytes; false when it cannot be read. */
async function holdsBytes(path: string, bytes: Uint8Array): Promise<boolean> {
  try {
    const found = await lstat(path);
    return (
      found.isFile() &&
      (found.mode & PERMISSION_BITS) === OWNER_ONLY_FILE_MODE &&
      found.size === bytes.byteLength &&
      (await readFile(path)).equals(bytes)
    );
  } catch {
    // The write that follows meets the same obstacle and says so.
    return false;
  }
}

/**
 * The mirrored delegation restored to its path, or null when there is none to restore. Only the
 * deletion that pulling the untracking commit caused is undone, and only once per commit: the
 * last commit touching the path must be that commit, and a later removal by the owner stands.
 */
export async function restoreMirroredConvergenceDelegation(
  root: string,
): Promise<Uint8Array | null> {
  if (!(await ignoresDelegation(root)) || (await trackedInHead(root))) return null;
  const last = await git(root, [
    "log",
    "-1",
    "--format=%H%x00%s",
    "--",
    CONVERGENCE_DELEGATION_PATH,
  ])
    .then((out) => out.trim().split("\0"))
    .catch(() => []);
  if (last.length !== 2 || last[1] !== DELEGATION_TRACKING_COMMIT_SUBJECT) return null;
  const marker = restoredMarkerPath(root);
  if ((await readFile(marker, "utf8").catch(() => "")).trim() === last[0]) return null;
  let bytes: Uint8Array;
  try {
    bytes = await readFile(mirrorPath(root));
  } catch {
    return null;
  }
  const target = resolve(root, CONVERGENCE_DELEGATION_PATH);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes, { flag: "wx" }).catch(() => undefined);
  await writeFile(marker, `${last[0]}\n`, { mode: 0o600 });
  return bytes;
}

async function git(root: string, args: string[]): Promise<string> {
  return (await execute("git", ["-C", root, ...args], { maxBuffer: 1024 * 1024 })).stdout;
}

async function trackedInHead(root: string): Promise<boolean> {
  return git(root, ["ls-tree", "--name-only", "HEAD", "--", CONVERGENCE_DELEGATION_PATH]).then(
    (out) => out.trim() === CONVERGENCE_DELEGATION_PATH,
    () => false,
  );
}

async function ignoresDelegation(root: string): Promise<boolean> {
  const text = await readFile(resolve(root, IGNORE_PATH), "utf8").catch(() => null);
  return text !== null && text.split("\n").some((line) => line.trim() === IGNORE_LINE);
}
