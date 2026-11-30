// A routing state file the resident core could not read as a whole (Lervo ADE rooms, "When the
// routing state fails"). The room goes on from what the process holds, which is nothing when it
// has just started, so what the agents owed each other before then is lost. Read as empty and
// overwritten, that loss showed nowhere. The file is set aside instead, and while it stands the
// operating attention report names it.
import { rename, stat } from "node:fs/promises";

import type { RoomRoutingUnreadableAttentionItemV1 } from "@lervo/application-contract";

/** Where the unreadable file is kept: one file, which the next unreadable one replaces. */
export function unreadableRoutingPath(path: string): string {
  return `${path}.unreadable`;
}

/**
 * Sets the unreadable routing file aside. A failure leaves it where it is, and the next change
 * writes over it as before the file was kept.
 */
export async function keepUnreadableRouting(path: string): Promise<void> {
  await rename(path, unreadableRoutingPath(path)).catch(() => undefined);
}

/** The routing file set aside, and since when. */
export interface UnreadableRouting {
  /** An absolute path on this host. */
  readonly path: string;
  readonly since: string;
  readonly ageSeconds: number;
}

/** The routing file set aside beside `path`, or null when there is none or it cannot be seen. */
export async function readUnreadableRouting(
  path: string,
  now: Date,
): Promise<UnreadableRouting | null> {
  const kept = unreadableRoutingPath(path);
  const found = await stat(kept).catch(() => null);
  if (found === null || !found.isFile()) return null;
  // Setting the file aside changed its status, not its content, so that time says since when.
  const since = found.ctime;
  return {
    path: kept,
    since: since.toISOString(),
    ageSeconds: Math.max(0, Math.floor((now.getTime() - since.getTime()) / 1000)),
  };
}

/** One owner item while the file stands: Lervo keeps it as the only record of what was lost. */
export function roomRoutingAttentionItems(
  kept: UnreadableRouting | null | undefined,
): RoomRoutingUnreadableAttentionItemV1[] {
  if (kept === null || kept === undefined) return [];
  return [
    {
      schemaVersion: 1,
      kind: "room_routing_unreadable",
      itemId: "room_routing_unreadable",
      state: "action_required",
      path: kept.path,
      since: kept.since,
      ageSeconds: kept.ageSeconds,
      actionOwner: "user",
      requiresUserAction: true,
      blocking: false,
      instruction:
        `Lervo could not read its room routing state and went on without it, so answers the ` +
        `agents owed each other before ${kept.since} may not return; mention the agent again ` +
        `where one is missing. The file is kept at ${kept.path}. Remove it once you have looked.`,
    },
  ];
}
