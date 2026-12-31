// A folder that many tests start from, made once for a test run and copied for each test.
import { constants, cpSync } from "node:fs";
import { access, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, resolve } from "node:path";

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
 * Fills the new folder `to` with what `prepare` makes in a folder it is given. The first test that
 * needs `name` prepares it, and every later one of the run, in any worker, copies the result: Git
 * and the stores write for hundreds of milliseconds, and a copy for a few. `name` therefore names
 * everything the content depends on, and the content must not hold its own path.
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
}
