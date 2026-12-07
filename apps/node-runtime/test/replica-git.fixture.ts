import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

/**
 * Turns off git's automatic maintenance in a fixture repository (pli_eac2794b). After a fetch or a
 * commit, git starts `git maintenance run --auto --detach`, which outlives the command that started
 * it. With git 2.55 and 2.56 (CI's), that run repacks after a fetch and rewrites `.git/info/refs`
 * and `.git/objects/info/packs`. The replica tests fetch bundles, and on a slow runner that
 * detached repack recreated `.git/info` and `.git/objects` after
 * `afterEach` had emptied `.git`: the removal then failed with ENOTEMPTY. The setting lives in the
 * repository, so every git process the code under test runs there reads it too.
 */
async function disableAutoMaintenance(root: string): Promise<void> {
  await execute("git", ["-C", root, "config", "maintenance.auto", "false"]);
}

/** Creates a repository on `main` in which git starts no detached maintenance. */
export async function initFixtureRepository(
  root: string,
  options: { bare?: boolean } = {},
): Promise<void> {
  await execute("git", [
    "init",
    "--quiet",
    ...(options.bare ? ["--bare"] : []),
    "-b",
    "main",
    root,
  ]);
  await disableAutoMaintenance(root);
}

/** Clones `source` into `target`, a repository in which git starts no detached maintenance. */
export async function cloneFixtureRepository(source: string, target: string): Promise<void> {
  await execute("git", ["clone", "--quiet", "--config", "maintenance.auto=false", source, target]);
}
