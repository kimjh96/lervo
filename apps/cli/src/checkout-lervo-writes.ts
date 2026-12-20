// Writes of a checkout's shared `.lervo/` files for its sync with the main checkout (pli_9e6e6b8f,
// pli_e08b1670): each whole, and a write into the main checkout only over the bytes compared.
import { createHash, randomUUID } from "node:crypto";
import { copyFile, link, lstat, mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** Where the main checkout keeps the bytes a worktree replaced or removed, one per path. */
export const CHECKOUT_LERVO_PREVIOUS = ".lervo/state/checkout-lervo/previous";

/** The SHA-256 of the file at `path`, or null when there is none. */
export async function digestOf(path: string): Promise<string | null> {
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

/** Where a write is staged in each checkout, under `.lervo/state/`, which neither side shares. */
const CHECKOUT_LERVO_STAGING = ".lervo/state/checkout-lervo/staging";

/**
 * Writes `from`'s bytes at `to` in the checkout at `root` whole: staged in that checkout's state and
 * renamed into place, so a reader sees the earlier bytes or these, never a part, and a write cut
 * short leaves nothing a sync would share.
 */
export async function place(root: string, from: string, to: string): Promise<void> {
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

/** Moves `from` to `to`; false when nothing is at `from`. */
async function moved(from: string, to: string): Promise<boolean> {
  return rename(from, to).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
}

/** Links `from` at `to`; false when something is already at `to`. */
async function linkedNew(from: string, to: string): Promise<boolean> {
  return link(from, to).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") return false;
      throw error;
    },
  );
}

/**
 * Replaces or removes the main checkout's file at `path` with the worktree's (`ours`, null for a
 * removal) only while it still holds the bytes the sync compared (`expected`, null for none):
 * another Lervo command there writes without the sync lock (pli_e08b1670). The file is moved
 * aside, the worktree's bytes are linked in its place, and the moved bytes are checked: bytes a
 * writer changed go back in place and the path is a conflict; the expected ones are kept under
 * `CHECKOUT_LERVO_PREVIOUS`, one copy per path. A file a writer adds or removes in between is a
 * conflict too. A reader sees one side's bytes whole, or no file between the move and the link.
 */
export async function replaceInRepository(
  repositoryRoot: string,
  workspacePath: string,
  path: string,
  expected: string | null,
  ours: string | null,
): Promise<boolean> {
  const target = resolve(repositoryRoot, path);
  const staging = resolve(repositoryRoot, CHECKOUT_LERVO_STAGING);
  const previous = resolve(repositoryRoot, CHECKOUT_LERVO_PREVIOUS, path.slice(".lervo/".length));
  await Promise.all([
    mkdir(dirname(target), { recursive: true }),
    mkdir(staging, { recursive: true }),
  ]);
  const incoming = ours === null ? null : resolve(staging, `${process.pid}.${randomUUID()}`);
  const replaced = expected === null ? null : resolve(staging, `${process.pid}.${randomUUID()}`);
  const keep = async (bytes: string): Promise<void> => {
    await mkdir(dirname(previous), { recursive: true });
    await rename(bytes, previous);
  };
  try {
    if (incoming !== null) await copyFile(resolve(workspacePath, path), incoming);
    if (replaced !== null && !(await moved(target, replaced))) return false;
    if (incoming !== null && !(await linkedNew(incoming, target))) {
      if (replaced !== null) await keep(replaced);
      return false;
    }
    if (replaced === null) return true;
    if ((await digestOf(replaced)) === expected) {
      await keep(replaced);
      return true;
    }
    if (incoming !== null) await rename(replaced, target);
    else if (!(await linkedNew(replaced, target))) await keep(replaced);
    return false;
  } finally {
    await Promise.all(
      [incoming, replaced].flatMap((file) => (file === null ? [] : [rm(file, { force: true })])),
    );
  }
}
