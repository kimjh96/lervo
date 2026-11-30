// A routing state file the resident core could not read as a whole (Lervo ADE rooms, "When the
// routing state fails"). The room goes on from what the process holds, which is nothing when it
// has just started, so what the agents owed each other before then is lost. Read as empty and
// overwritten, that loss showed nowhere. The file is set aside instead, and while it stands the
// operating attention report names it.
import { readdir, rename, stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import type { RoomRoutingUnreadableAttentionItemV1 } from "@lervo/application-contract";

/** Files kept under their own names: the first ones, which no later file ever replaces. */
export const KEPT_UNREADABLE_ROUTING_FILES = 4;
/** The one name every later unreadable file takes, each replacing the one before it. */
const LATEST = "latest";

const keptPrefix = (path: string): string => `${basename(path)}.unreadable.`;

/** The files set aside beside `path`, by name: the numbered ones in order, then the latest. */
async function keptNames(path: string): Promise<string[]> {
  const prefix = keptPrefix(path);
  const names = await readdir(dirname(path)).catch(() => []);
  const suffixes = names
    .filter((name) => name.startsWith(prefix))
    .map((name) => name.slice(prefix.length))
    .filter((suffix) => suffix === LATEST || /^\d{1,16}$/u.test(suffix));
  const numbered = suffixes.filter((suffix) => suffix !== LATEST).sort((a, b) => +a - +b);
  return [...numbered, ...suffixes.filter((suffix) => suffix === LATEST)];
}

/**
 * Sets the unreadable routing file aside, never over a file the owner may not have seen: under
 * the time it was found while fewer than four stand, and as the latest one after that. A failure
 * leaves it where it is, and the next change writes over it as before the file was kept.
 */
export async function keepUnreadableRouting(path: string, nowMs: number): Promise<void> {
  const kept = await keptNames(path);
  const numbered = kept.filter((suffix) => suffix !== LATEST);
  const free = numbered.length < KEPT_UNREADABLE_ROUTING_FILES && !numbered.includes(`${nowMs}`);
  const target = `${path}.unreadable.${free ? nowMs : LATEST}`;
  await rename(path, target).catch(() => undefined);
}

/** A routing file set aside, and since when. */
export interface UnreadableRouting {
  /** An absolute path on this host. */
  readonly path: string;
  /** The part of its name that tells it from the others: a time in milliseconds, or `latest`. */
  readonly name: string;
  readonly since: string;
  readonly ageSeconds: number;
}

/** The routing files set aside beside `path`, at most five; none when they cannot be seen. */
export async function readUnreadableRouting(path: string, now: Date): Promise<UnreadableRouting[]> {
  const found: UnreadableRouting[] = [];
  for (const name of (await keptNames(path)).slice(0, KEPT_UNREADABLE_ROUTING_FILES + 1)) {
    const kept = resolve(dirname(path), `${keptPrefix(path)}${name}`);
    const status = await stat(kept).catch(() => null);
    if (status === null || !status.isFile()) continue;
    // Setting the file aside changed its status, not its content, so that time says since when.
    const since = status.ctime;
    found.push({
      path: kept,
      name,
      since: since.toISOString(),
      ageSeconds: Math.max(0, Math.floor((now.getTime() - since.getTime()) / 1000)),
    });
  }
  return found;
}

/** One owner item per file: Lervo keeps each as the only record of what was lost. */
export function roomRoutingAttentionItems(
  kept: readonly UnreadableRouting[] | null | undefined,
): RoomRoutingUnreadableAttentionItemV1[] {
  return (kept ?? []).map(({ path, name, since, ageSeconds }) => ({
    schemaVersion: 1,
    kind: "room_routing_unreadable",
    itemId: `room_routing_unreadable_${name}`,
    state: "action_required",
    path,
    since,
    ageSeconds,
    actionOwner: "user",
    requiresUserAction: true,
    blocking: false,
    instruction:
      `Lervo could not read its room routing state and went on without it, so answers the ` +
      `agents owed each other before ${since} may not return; mention the agent again where ` +
      `one is missing. The file is kept at ${path}. Remove it once you have looked.` +
      (name === LATEST
        ? ` It is the latest of more unreadable files than Lervo keeps: an earlier one in its place was replaced.`
        : ""),
  }));
}
