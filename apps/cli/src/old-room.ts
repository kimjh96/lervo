// What the old room rules left on this host (ADR-0700, "Moving old records"): the answers agents
// owed each other, and the messages that were held. Read as they are: the router drops what is
// older than a day or malformed, and a move that did the same would lose it.
import { readPrivateJsonFile } from "@lervo/repository-knowledge-runtime";
import {
  canonicalJson,
  owedAnswerId,
  sha256,
  type OldOwedAnswer,
} from "@lervo/repository-knowledge";

import { isExchangeCounted, type ExchangeCounted } from "./room-exchange-state.js";
import { isDelivery, isOwed } from "./room-routing-read.js";
import type { HeldFor, PendingDelivery } from "./room-routing-state.js";

const MAX_FILE_BYTES = 4 * 1024 * 1024;

export interface HeldOldMessage extends PendingDelivery {
  readonly heldFor: HeldFor;
}

/** An entry that is malformed, named by what it holds, and its conversation when that is there. */
export interface MalformedOldRoomEntry {
  readonly id: string;
  readonly workspaceId: string | null;
}

export interface OldRoom {
  readonly owed: readonly OldOwedAnswer[];
  readonly malformed: readonly MalformedOldRoomEntry[];
  readonly held: readonly HeldOldMessage[];
  /** Messages that were only counted: their words were not kept. */
  readonly counted: readonly ExchangeCounted[];
}

export const EMPTY_OLD_ROOM: OldRoom = { owed: [], malformed: [], held: [], counted: [] };

/** The routing state is there, and is not one. */
export class OldRoomUnreadableError extends Error {
  readonly code = "old_room_unreadable";
  constructor() {
    super("The old room state could not be read; what agents owed each other has not moved.");
    this.name = "OldRoomUnreadableError";
  }
}

const entries = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

const field = (value: unknown, name: string): unknown =>
  value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)[name]
    : undefined;

function malformed(list: string, value: unknown, conversation: unknown): MalformedOldRoomEntry {
  return {
    id: `room-routing/${list}/${sha256(canonicalJson(value ?? null)).slice(7, 19)}`,
    workspaceId: typeof conversation === "string" && conversation !== "" ? conversation : null,
  };
}

/** The same entry twice is one: a move never counts it as two. */
const once = <T>(items: readonly T[], id: (item: T) => string): T[] => [
  ...new Map(items.map((item) => [id(item), item])).values(),
];

const isHeld = (value: unknown): value is HeldOldMessage =>
  isDelivery(value) && value.heldFor !== undefined;

/** Reads the routing state at `path`; a host without one owes nothing. */
export async function readOldRoom(path: string): Promise<OldRoom> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  if (file.status === "absent") return EMPTY_OLD_ROOM;
  const state = file.status === "read" ? file.value : null;
  if (state === null || typeof state !== "object" || Array.isArray(state))
    throw new OldRoomUnreadableError();
  const owed = entries(field(state, "owed"));
  const deliveries = entries(field(state, "deliveries"));
  const counted = entries(field(state, "counted"));
  return {
    owed: once(
      owed.filter(isOwed).map(({ workspaceId, agentId, waiting, atMs }) => ({
        workspaceId,
        agentId,
        waiting,
        atMs,
      })),
      owedAnswerId,
    ),
    malformed: once(
      [
        ...owed
          .filter((value) => !isOwed(value))
          .map((value) => malformed("owed", value, field(value, "workspaceId"))),
        // A delivery that was not held had gone to its session; only a held one waits here.
        ...deliveries
          .filter((value) => field(value, "heldFor") !== undefined && !isDelivery(value))
          .map((value) => malformed("held", value, field(field(value, "heldFor"), "workspaceId"))),
        ...counted
          .filter((value) => !isExchangeCounted(value))
          .map((value) => malformed("counted", value, field(value, "workspaceId"))),
      ],
      ({ id }) => id,
    ),
    held: deliveries.filter(isHeld),
    counted: counted.filter(isExchangeCounted),
  };
}

/** Both together, each entry once; of one that changed, the later. */
export function mergeOldRooms(earlier: OldRoom, later: OldRoom): OldRoom {
  return {
    owed: once([...earlier.owed, ...later.owed], owedAnswerId),
    malformed: once([...earlier.malformed, ...later.malformed], ({ id }) => id),
    held: once([...earlier.held, ...later.held], ({ deliveryId }) => deliveryId),
    counted: once(
      [...earlier.counted, ...later.counted],
      ({ workspaceId, agentId, oldestAtMs }) => `${workspaceId}/${agentId}/${oldestAtMs}`,
    ),
  };
}
