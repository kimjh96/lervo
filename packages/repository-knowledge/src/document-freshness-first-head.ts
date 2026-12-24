import { readFile } from "node:fs/promises";

import { residentGit } from "./document-freshness-resident-git.js";

/** The first commit a checkout's HEAD named, and when. */
export interface FirstHead {
  revision: string;
  at: Date;
}

/** The entry Git writes when it begins a HEAD log: from no commit, by someone, at a time. */
const FIRST_ENTRY = /^0{40,64} ([a-f0-9]{40,64}) .*> (\d+) [+-]\d{4}(?:\t|$)/u;

/**
 * The first commit HEAD named in `root`, by Git's own log of that checkout's HEAD. A worktree has
 * its own log, which begins when Git adds the worktree. Null when the log is missing or its
 * beginning expired: then an earlier HEAD may be unknown.
 */
export async function firstHead(root: string): Promise<FirstHead | null> {
  try {
    const path = await residentGit(root, [
      ...["rev-parse", "--path-format=absolute", "--git-path"],
      "logs/HEAD",
    ]);
    const entry = FIRST_ENTRY.exec((await readFile(path.trimEnd(), "utf8")).split("\n", 1)[0]!);
    return entry === null ? null : { revision: entry[1]!, at: new Date(Number(entry[2]) * 1000) };
  } catch {
    return null;
  }
}
