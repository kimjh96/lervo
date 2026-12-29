// A copy of the checkout as it stands, with the author's uncommitted changes, so that a trial reads
// one state from its first run to its last while the author goes on editing (ADR-1090).
import { execFile as execFileCallback } from "node:child_process";
import { constants } from "node:fs";
import { appendFile, cp, mkdir, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { gitIn } from "./changed-lines.mjs";

const execFile = promisify(execFileCallback);

/** The file is gone from the checkout, or a file now stands where its folder was. */
const NOT_THERE = new Set(["ENOENT", "ENOTDIR"]);

const pathsOf = (listed) => listed.split("\0").filter((path) => path !== "");

/**
 * The listed paths without a trailing slash, and without those below another one: Git names a folder
 * that holds nothing else and also what is in it, and the link of the folder already leads there.
 */
function outermost(paths) {
  const folders = paths.filter((path) => path.endsWith("/"));
  return paths
    .filter((path) => !folders.some((folder) => path !== folder && path.startsWith(folder)))
    .map((path) => path.replace(/\/$/u, ""));
}

/** Gives the copy's index the entries of the checkout's, so both name the same files as Git's. */
async function copyIndex(git, copy) {
  const entries = await git("ls-files", "-s", "-z");
  const filling = execFile("git", ["-C", copy, "update-index", "-z", "--index-info"]);
  filling.child.stdin.end(entries);
  await filling;
}

/**
 * Copies the checkout at `root` to `copy`, a path that does not exist yet. What Git ignores, such as
 * installed packages and builds, is linked and not copied; it is only read.
 */
export async function copyCheckout(root, copy) {
  const git = gitIn(root);
  await git("clone", "-q", "--shared", "--no-checkout", root, copy);
  await copyIndex(git, copy);
  const [files, ignored] = await Promise.all([
    git("ls-files", "-z", "--cached", "--others", "--exclude-standard"),
    git("ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"),
  ]);
  await Promise.all(
    [...new Set(pathsOf(files))].map(async (path) => {
      try {
        await cp(join(root, path), join(copy, path), {
          recursive: true,
          verbatimSymlinks: true,
          mode: constants.COPYFILE_FICLONE,
        });
      } catch (error) {
        if (!NOT_THERE.has(error.code)) throw error;
      }
    }),
  );
  const linked = outermost(pathsOf(ignored));
  for (const path of linked) {
    await mkdir(dirname(join(copy, path)), { recursive: true });
    await symlink(join(root, path), join(copy, path));
  }
  // A rule for a folder does not match the link that stands for it.
  const rules = linked.map((path) => `/${path.replace(/[\\*?[]/gu, String.raw`\$&`)}\n`);
  await appendFile(join(copy, ".git/info/exclude"), rules.join(""));
}
