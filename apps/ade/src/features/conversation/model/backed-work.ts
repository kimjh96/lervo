// The work a backed @Name in an agent's message went with, through the core's `work.read` (work
// record names, "A name that shows a hand-over"). The core judges and reads the records; this only
// asks and says how the answer reads.
import type { WorkReadResult } from "@lervo/session-host-contract";

import type { ApplicationCommands } from "../../../ports";

export type BackedWork = NonNullable<WorkReadResult["work"]>;

/**
 * Which backed name to read: the record, who wrote the message, who it named, and when. A person
 * party, which only a next step names, is null.
 */
export interface BackedName {
  readonly itemId: string;
  readonly from: string | null;
  readonly to: string | null;
  /** When the core judged the names, the time of the `work_mentions` line. */
  readonly atMs: number;
}

/** Reads one backed name's work in the conversation; null when the core finds none. */
export type BackedWorkReader = (name: BackedName) => Promise<BackedWork | null>;

/** The reader of a conversation's backed names. */
export function backedWorkReader(
  commands: ApplicationCommands,
  workspaceId: string,
): BackedWorkReader {
  return async ({ itemId, from, to, atMs }) =>
    (
      await commands.run("work.read", {
        workspaceId,
        itemId,
        fromAgentId: from,
        toAgentId: to,
        at: new Date(atMs).toISOString(),
      })
    ).work;
}

/** The first characters of a commit, as the interface shows commits. */
export const shortCommit = (commit: string | null): string | null =>
  commit === null ? null : commit.slice(0, 9);

/** The short number of a record, as `lervo work` prints it: `pli_` and its first 8 digits. */
export const shortItem = (itemId: string): string => itemId.slice(0, "pli_".length + 8);
