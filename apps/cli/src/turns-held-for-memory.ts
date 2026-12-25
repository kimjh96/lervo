// The turns that wait for this computer's memory, as the core last left them (pli_e350d104): the
// owner's list reads them here, because the core that holds them is one process and the list is read
// in any. The file holds IDs, paths, and times, and no words.
import { dirname, resolve } from "node:path";

import type { TurnsWaitForMemoryAttentionItemV1 } from "@lervo/application-contract";
import type { WorkLedger } from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import type { TurnsHeldForMemory } from "./turn-memory-gate.js";

const MAX_FILE_BYTES = 256 * 1024;

export function turnsHeldForMemoryPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "turns-held-for-memory.json");
}

export async function keepTurnsHeldForMemory(
  path: string,
  held: TurnsHeldForMemory | null,
): Promise<void> {
  await writePrivateJsonFile(path, { schemaVersion: 1, held });
}

/** What waits, null when nothing does, or `unreadable` when the file is there and does not read. */
export async function readTurnsHeldForMemory(
  path: string,
): Promise<TurnsHeldForMemory | null | "unreadable"> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  if (file.status === "absent") return null;
  if (file.status === "invalid") return "unreadable";
  const held = (file.value as { held?: unknown } | null)?.held;
  if (held === null) return null;
  return Array.isArray((held as Partial<TurnsHeldForMemory> | undefined)?.turns)
    ? (held as TurnsHeldForMemory)
    : "unreadable";
}

const ITEM = {
  schemaVersion: 1,
  kind: "turns_wait_for_memory",
  itemId: "turns_wait_for_memory",
  state: "lervo_debt",
  actionOwner: "host resident",
  requiresUserAction: false,
  blocking: false,
} as const;

/** One item for the turns of a repository that wait, each with the title its record has now. */
export function turnsWaitForMemoryItems(
  held: TurnsHeldForMemory | null | "unreadable",
  repositoryRoot: string,
  records: Pick<WorkLedger["records"], "get"> | null,
): TurnsWaitForMemoryAttentionItemV1[] {
  if (held === "unreadable")
    return [
      {
        ...ITEM,
        level: "unknown",
        since: null,
        readAt: null,
        turns: null,
        instruction:
          "Lervo could not read which agent turns wait for this computer's memory. The core writes it again the next time a turn waits or it starts.",
      },
    ];
  const turns = (held?.turns ?? [])
    .filter(({ root }) => root === repositoryRoot)
    .map(({ itemId, revision, agentId, workspaceId }) => ({
      workItemId: itemId,
      revision,
      title: records?.get(itemId)?.title ?? null,
      agentId,
      workspaceId,
    }));
  if (held === null || turns.length === 0) return [];
  const { level, since, readAt } = held;
  const count = turns.length === 1 ? "1 agent turn waits" : `${turns.length} agent turns wait`;
  return [
    {
      ...ITEM,
      level,
      since,
      readAt,
      turns,
      instruction: `${count} because this computer was critically short of memory; the level read ${level} at ${readAt}. Lervo starts them one after another once it is no longer critical. Quitting an app that holds much memory lets them start sooner, and a message you write to an agent still starts its turn.`,
    },
  ];
}
