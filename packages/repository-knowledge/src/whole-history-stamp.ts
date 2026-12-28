import { stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { fileStamp } from "./file-stamp.js";
import { optionalGitRead } from "./optional-git-read.js";

/**
 * Where Git replaces a file to cut a history (`shallow`) or to swap a part of it (a replacement
 * ref, loose, packed or in a ref table). Git renames the new file into place, which moves the
 * directory's stamp even when the change is taken back later.
 */
const REPLACED_IN = [".", "refs/replace", "reftable"] as const;

async function directoryStamp(path: string): Promise<string> {
  try {
    return fileStamp(await stat(path, { bigint: true }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    throw error;
  }
}

async function absent(path: string): Promise<boolean> {
  return (await directoryStamp(path)) === "absent";
}

/**
 * Names the state in which a commit's name decides its history, or null where it does not: in a
 * shallow clone, under a replacement ref or a grafts file, and where Git could not answer.
 *
 * What was read between two equal stamps was read from whole histories. One stamp cannot say so,
 * because a fetch can cut the history right after it, and mend it before the next look.
 */
export async function wholeHistoryStamp(root: string): Promise<string | null> {
  const located = await optionalGitRead(root, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
    "--git-path",
    "info/grafts",
  ]);
  const [common, grafts] = located?.split("\n") ?? [];
  if (!common || !grafts) return null;
  try {
    // The stamps come first: a change after them, even before the questions below, moves the next.
    const stamps = await Promise.all(
      [...REPLACED_IN.map((path) => resolve(common, path)), dirname(grafts)].map(directoryStamp),
    );
    const [shallow, replaced, ungrafted] = await Promise.all([
      optionalGitRead(root, ["rev-parse", "--is-shallow-repository"]),
      // Git lists them from where it reads them, which GIT_REPLACE_REF_BASE can move.
      optionalGitRead(root, ["replace", "--list"]),
      absent(grafts),
    ]);
    return shallow?.trim() === "false" && replaced === "" && ungrafted ? stamps.join("\n") : null;
  } catch {
    return null;
  }
}
