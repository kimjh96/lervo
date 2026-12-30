import { constants } from "node:fs";
import { access, mkdir, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { shareModuleFiles } from "./test-module-files.mjs";

/** The checkout's folder for them: Git ignores it, and it goes with the checkout. */
const KEPT = resolve(import.meta.dirname, "../../../node_modules/.cache/lervo-tests");
/** How long one folder is used before the next one starts empty. */
const PERIOD_MS = 3 * 24 * 60 * 60 * 1000;

/** Whether this process may write in `directory`, made when it is missing. */
async function writable(directory) {
  try {
    await mkdir(directory, { recursive: true });
    await access(directory, constants.W_OK);
    return true;
  } catch (error) {
    if (["EACCES", "EPERM", "EROFS"].includes(error.code)) return false;
    throw error;
  }
}

/**
 * The folder of the files that every run would otherwise write anew with the same content, and that
 * runs of one checkout share: transformed modules and Node's compile cache. macOS keeps each new
 * file in its file event service, and these were half of what a small run wrote (pli_9e094cf1).
 *
 * A folder is named by its period. Of the earlier ones only the last stays, for a run that began in
 * it, so nothing is removed file by file while another run reads it. A CI job starts on an empty
 * disk, and a trial of a change may write nothing in the checkout, so both get a folder in their run.
 */
export async function keptTestFiles(
  run,
  { kept = KEPT, now = Date.now(), env = process.env } = {},
) {
  const inRun = resolve(run, "kept");
  if (env.CI === "true") return inRun;
  const period = Math.floor(now / PERIOD_MS);
  const directory = resolve(kept, String(period));
  if (!(await writable(directory))) return inRun;
  const ended = (await readdir(kept)).filter((name) => Number(name) < period - 1);
  await Promise.all(ended.map((name) => rm(resolve(kept, name), { recursive: true, force: true })));
  return directory;
}

/** Vitest global setup, after the one that makes the run's folder. */
export default async function setup(project) {
  const kept = await keptTestFiles(project.getProvidedContext().lervoTestRunDirectory);
  await shareModuleFiles(project, resolve(kept, "modules"));
  project.provide("lervoTestCompileCache", resolve(kept, "compile-cache"));
}
