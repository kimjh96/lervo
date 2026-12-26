// The turns that wait for this computer's memory, as the core last left them (pli_e350d104): the
// owner's list reads them here, because the core that holds them is one process and the list is read
// in any. The file holds IDs, paths, and times, and no words.
import { dirname, resolve } from "node:path";

import type { TurnsWaitForMemoryAttentionItemV1 } from "@lervo/application-contract";
import type { WorkLedger } from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import {
  type HeldTurn,
  MEMORY_WAIT_REASONS,
  type MemoryWaitReason,
  strongestWaitReason,
  type TurnsHeldForMemory,
} from "./turn-memory-gate.js";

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
  const turns = (held as Partial<TurnsHeldForMemory> | undefined)?.turns;
  return Array.isArray(turns) && turns.every(isHeldTurn)
    ? (held as TurnsHeldForMemory)
    : "unreadable";
}

function isHeldTurn(turn: unknown): boolean {
  const { reason, since } = (turn ?? {}) as Partial<HeldTurn>;
  return (
    reason !== undefined &&
    MEMORY_WAIT_REASONS.includes(reason) &&
    !Number.isNaN(Date.parse(since!))
  );
}

/** What the owner's list says of turns that wait, by the strongest reason among them. */
const INSTRUCTIONS: Readonly<
  Record<MemoryWaitReason, (waiting: string, level: string, readAt: string) => string>
> = {
  critical: (waiting, level, readAt) =>
    `${waiting} because this computer was critically short of memory; the level read ${level} at ${readAt}. Lervo starts them one after another once it is no longer critical. Quitting an app that holds much memory lets them start sooner, and a message you write to an agent still starts its turn.`,
  level_unread: (waiting, level, readAt) =>
    `${waiting} because Lervo could not read how short of memory this computer is; the level read ${level} at ${readAt}. Lervo starts them one after another until it can read the level. A message you write to an agent still starts its turn.`,
  behind_others: (waiting, level, readAt) =>
    `${waiting} behind turns that waited for this computer's memory; the level read ${level} at ${readAt}. Lervo starts them after those. A message you write to an agent still starts its turn.`,
};
const UNREADABLE_INSTRUCTION =
  "Lervo could not read which agent turns wait for this computer's memory. The core writes it again the next time a turn waits or it starts.";

/** How the number of waiting turns is said. */
function turnsWaiting(count: number): string {
  return count === 1 ? "1 agent turn waits" : `${count} agent turns wait`;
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
        reason: null,
        level: "unknown",
        since: null,
        readAt: null,
        turns: null,
        instruction: UNREADABLE_INSTRUCTION,
      },
    ];
  const waiting = (held?.turns ?? []).filter(({ root }) => root === repositoryRoot);
  const reason = strongestWaitReason(waiting.map((turn) => turn.reason));
  if (held === null || reason === null) return [];
  const turns = waiting.map(({ itemId, revision, agentId, workspaceId }) => ({
    workItemId: itemId,
    revision,
    title: records?.get(itemId)?.title ?? null,
    agentId,
    workspaceId,
  }));
  const { level, readAt } = held;
  const [since] = waiting.map((turn) => turn.since).sort();
  return [
    {
      ...ITEM,
      reason,
      level,
      since: since!,
      readAt,
      turns,
      instruction: INSTRUCTIONS[reason](turnsWaiting(turns.length), level, readAt),
    },
  ];
}
