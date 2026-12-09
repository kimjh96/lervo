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
/** A branch head only, with the hook's UTC time: a tag or a note names no work that lands. */
const LINE = /^([a-f0-9]{40,64}) (refs\/heads\/[!-~]{1,239}) (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)$/u;

export interface ClaimedPushes {
  /** The heads in the order they were pushed, each once, at its latest push. */
  readonly heads: readonly WorkPushedHead[];
  /** Removes the claimed markers, once what they held is written. */
  release(): Promise<void>;
}

/** A head a marker line names, with the time the hook wrote it. */
type PushedLine = WorkPushedHead & { readonly at: string };

/** The branch heads one claimed marker file names, in the order the hook appended them. */
async function markerLines(path: string): Promise<PushedLine[]> {
  const stats = await lstat(path).catch(() => null);
  if (stats === null || !stats.isFile() || stats.size > MAXIMUM_MARKER_BYTES) return [];
  return (await readFile(path, "utf8").catch(() => "")).split("\n").flatMap((line) => {
    const parsed = LINE.exec(line.trim());
    return parsed === null ? [] : [{ commit: parsed[1]!, ref: parsed[2]!, at: parsed[3]! }];
  });
}

/**
 * The heads a hook named under the checkout `directory` is in, claimed; null outside Git. A claim
 * an earlier end left can be read after the marker a later push started, so the heads are ordered
 * by the time each push wrote, not by file; a head pushed again counts at its latest push.
 */
export async function claimPushedHeads(directory: string): Promise<ClaimedPushes | null> {
  const marker = await gitMarkerPath(directory, MARKER);
  if (marker === null) return null;
  const files = await claimMarkerFiles(dirname(marker), MARKER);
  const lines = (await Promise.all(files.map(markerLines))).flat();
  const ordered = lines.toSorted((first, second) => first.at.localeCompare(second.at));
  const heads = ordered
    .filter(
      (line, index) =>
        !ordered
          .slice(index + 1)
          .some((later) => later.commit === line.commit && later.ref === line.ref),
    )
    .map(({ commit, ref }) => ({ commit, ref }));
  return {
    heads,
    release: async () => {
      await Promise.all(files.map((path) => rm(path, { force: true })));
    },
  };
}
