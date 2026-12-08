// The pushed-heads marker (ADR-0789). Lervo's pre-push hook appends one line per branch head a
// push sends, `<commit> <remote ref> <time>`, to `lervo/pushed` under the checkout's Git directory.
// A turn's end in that checkout claims the marker, keeps the heads with the record the turn was for,
// and removes the marker once that is written; a marker it could not write stays for the next end.
import { lstat, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";

import type { WorkPushedHead } from "@lervo/repository-knowledge";

import { claimMarkerFiles, gitMarkerPath } from "./git-directory-markers.js";

/** A marker larger than this is not read; it is removed, and the heads it held are not kept. */
const MAXIMUM_MARKER_BYTES = 64 * 1024;
const MARKER = "pushed";
/** A branch head only: a tag or a note names no work that lands. */
const LINE = /^([a-f0-9]{40,64}) (refs\/heads\/[!-~]{1,239}) \S+$/u;

export interface ClaimedPushes {
  /** The heads in the order they were pushed, each once. */
  readonly heads: readonly WorkPushedHead[];
  /** Removes the claimed markers, once what they held is written. */
  release(): Promise<void>;
}

/** The heads a hook named under the checkout `directory` is in, claimed; null outside Git. */
export async function claimPushedHeads(directory: string): Promise<ClaimedPushes | null> {
  const marker = await gitMarkerPath(directory, MARKER);
  if (marker === null) return null;
  const files = await claimMarkerFiles(dirname(marker), MARKER);
  const heads: WorkPushedHead[] = [];
  for (const path of files) {
    const stats = await lstat(path).catch(() => null);
    if (stats === null || !stats.isFile() || stats.size > MAXIMUM_MARKER_BYTES) continue;
    for (const line of (await readFile(path, "utf8").catch(() => "")).split("\n")) {
      const parsed = LINE.exec(line.trim());
      if (parsed === null) continue;
      const head = { commit: parsed[1]!, ref: parsed[2]! };
      if (!heads.some(({ commit, ref }) => commit === head.commit && ref === head.ref))
        heads.push(head);
    }
  }
  return {
    heads,
    release: async () => {
      await Promise.all(files.map((path) => rm(path, { force: true })));
    },
  };
}
