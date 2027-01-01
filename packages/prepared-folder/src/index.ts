// A folder that many tests start from, made once for a test run and copied for each test.
import { chmodSync, constants, cpSync, readdirSync, statSync } from "node:fs";
import { access, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";

/** Inside the run's own folder, so what is prepared ends with the run and never reaches the next. */
const PREPARED = "lervo-prepared";
/** What a rename says when another worker's folder already has the name. */
const TAKEN = new Set(["EEXIST", "ENOTEMPTY"]);

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "";

async function present(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (codeOf(error) === "ENOENT") return false;
    throw error;
  }
}

/**
 * Refuses a prepared folder that names where it was made: that place is gone once it is kept, so a
 * copy would point to nothing. `place` is the random name in that path, which no spelling of the
 * path through a symbolic link changes.
 */
async function assertNamesNoPlace(directory: string, place: string): Promise<void> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const naming = await Promise.all(
    entries.map(async (entry) => {
      const path = join(entry.parentPath, entry.name);
      const named =
        (entry.isFile() && (await readFile(path)).includes(place)) ||
        (entry.isSymbolicLink() && (await readlink(path)).includes(place));
      return named ? [relative(directory, path)] : [];
    }),
  );
  const paths = naming.flat().sort();
  if (paths.length > 0)
    throw new Error(`What was prepared names the folder it was made in: ${paths.join(", ")}`);
}

/** Gives every folder of `copy` the mode it has in `kept`; `cpSync` carries only those of files. */
function copyFolderModes(kept: string, copy: string): void {
  const folders = readdirSync(kept, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => relative(kept, join(entry.parentPath, entry.name)));
  // The deepest first, so a folder that may not be entered is closed after what it holds.
  for (const folder of ["", ...folders].reverse()) {
    const { mode } = statSync(join(kept, folder));
    if (statSync(join(copy, folder)).mode !== mode) chmodSync(join(copy, folder), mode);
  }
}

/**
 * Fills the new folder `to` with what `prepare` makes in a folder it is given. The first test that
 * needs `name` prepares it, and every later one of the run, in any worker, copies the result: Git
 * and the stores write for hundreds of milliseconds, and a copy for a few. `name` therefore names
 * everything the content depends on, and content that names its own path is refused.
 */
export async function copyPrepared(
  name: string,
  to: string,
  prepare: (directory: string) => Promise<void>,
): Promise<void> {
  const parent = resolve(tmpdir(), PREPARED);
  const kept = resolve(parent, name);
  if (!(await present(kept))) {
    await mkdir(parent, { recursive: true });
    const own = await mkdtemp(resolve(parent, `.${name}-`));
    try {
      // Under the name the copy gets, for what is made from a folder's name.
      const directory = resolve(own, basename(to));
      await mkdir(directory);
      await prepare(directory);
      await assertNamesNoPlace(directory, basename(own));
      // In one step, so no worker copies a folder that is still being prepared.
      await rename(directory, kept).catch((error: unknown) => {
        if (!TAKEN.has(codeOf(error))) throw error;
      });
    } finally {
      await rm(own, { recursive: true, force: true });
    }
  }
  // Without a pause between files: macOS wakes its file event service about once for each stretch of
  // 10 ms that has a change, so files spread over time cost more than the same files at once.
  cpSync(kept, to, {
    recursive: true,
    errorOnExist: true,
    force: false,
    mode: constants.COPYFILE_FICLONE,
    verbatimSymlinks: true,
  });
  copyFolderModes(kept, to);
}
