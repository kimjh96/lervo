// The attention item of messages the exchange holds (Lervo ADE rooms, "Bounds"): one per
// conversation of a repository with messages waiting, read from the routing state file. Lervo
// debt: the window slides or a decider resumes the loop, and the owner's turn also releases them.
import { dirname, resolve } from "node:path";

import type {
  RoomExchangeHeldAttentionItemV1,
  WorkRecordsUnmovedAttentionItemV1,
} from "@lervo/application-contract";
import { readPrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { readRoutingState } from "./room-routing-read.js";
import { reasonOf, type RoutingState } from "./room-routing-state.js";
import { readWorkMoveState, workMoveAttentionItems } from "./work-move-state.js";
import { readUnreadableRouting, type UnreadableRouting } from "./room-routing-unreadable.js";

const MAX_FILE_BYTES = 4 * 1024 * 1024;

/** The routing state the file at `path` holds, or null when it cannot be read. */
export async function readHeldRouting(path: string, now: Date): Promise<RoutingState | null> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES).catch(() => null);
  if (file === null || file.status !== "read") return null;
  return readRoutingState(file.value, now.getTime());
}

/** One item for each conversation of `repositoryRoot` whose agents' messages wait. */
export function roomExchangeAttentionItems(
  state: RoutingState | null | undefined,
  repositoryRoot: string,
): RoomExchangeHeldAttentionItemV1[] {
  if (state === null || state === undefined) return [];
  const conversations = new Map<string, { held: number; oldest: number }>();
  const count = (workspaceId: string, atMs: number, held: number) => {
    const seen = conversations.get(workspaceId) ?? { held: 0, oldest: atMs };
    conversations.set(workspaceId, { held: seen.held + held, oldest: Math.min(seen.oldest, atMs) });
  };
  // A busy session's hold ends with its turn; what the exchange holds, and what any hold merged
  // into a count, is attention.
  for (const delivery of state.deliveries) {
    const held = delivery.heldFor;
    if (held === undefined || reasonOf(held) === "busy") continue;
    if (delivery.mention?.repositoryRoot === repositoryRoot)
      count(held.workspaceId, delivery.atMs, 1);
  }
  for (const counted of state.counted)
    if (counted.repositoryRoot === repositoryRoot)
      count(counted.workspaceId, counted.oldestAtMs, 0);
  // A loop its own lead resumed with no product owner stays visible for a day.
  for (const debt of state.debts)
    if (debt.repositoryRoot === repositoryRoot) count(debt.workspaceId, debt.atMs, 0);
  return [...conversations].map(([workspaceId, { held, oldest }]) => {
    const counted = state.counted
      .filter((item) => item.workspaceId === workspaceId)
      .reduce((sum, item) => sum + item.count, 0);
    // A conversation can hold several stopped loops; the item names the first and every decider.
    const stops = state.stopped.filter((item) => item.workspaceId === workspaceId);
    const stop = stops[0];
    const waiting = held + counted;
    const since = new Date(oldest).toISOString();
    const deciders = [...new Set(stops.flatMap((item) => item.deciders))];
    const resumedFromInside = [
      ...new Set(
        state.debts.filter((debt) => debt.workspaceId === workspaceId).map((debt) => debt.agentId),
      ),
    ];
    const inside =
      resumedFromInside.length === 0
        ? ""
        : ` ${resumedFromInside.join(", ")} resumed a loop it was in, with no product owner hired to decide it.`;
    return {
      schemaVersion: 1,
      kind: "room_exchange_held",
      itemId: `room_exchange_held_${workspaceId}`,
      state: "lervo_debt",
      workspaceId,
      waiting,
      since,
      stopped: stop?.reason ?? null,
      deciders,
      noProductOwner:
        stops.some((item) => item.noProductOwner === true) || resumedFromInside.length > 0,
      resumedFromInside,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction:
        stop === undefined
          ? `Lervo debt: ${waiting} ${waiting === 1 ? "message waits" : "messages wait"} in ${workspaceId} for the exchange budget's window, since ${since}; they go out as it slides, and none is dropped.${inside}`
          : `Lervo debt: ${stops.length === 1 ? `a ${stop.reason === "depth" ? "chain past the depth bound" : "loop with no evidence of progress"}` : `${stops.length} loops`} stopped in ${workspaceId}, and ${waiting} ${waiting === 1 ? "message waits" : "messages wait"}. ${deciders.length === 0 ? "No agent may resume it: no product owner is hired and the conversation has no lead, so your next turn in the conversation resumes it." : `${deciders.join(", ")} decides in one turn and resumes it with the line \`lervo: resume exchange\`. Your next turn in the conversation also resumes it.`}${inside}`,
    };
  });
}

/** Who releases what a room's exchange holds: the router as the window slides, or a decider. */
export function exchangeHeldStep(item: RoomExchangeHeldAttentionItemV1) {
  return {
    actor: item.stopped === null ? "room router" : item.deciders.join(", ") || "lead",
    waitingSince: item.since,
    recommendation:
      item.stopped === null
        ? "Release the held messages as the exchange window slides"
        : "Decide the stopped loop in one turn and resume it with `lervo: resume exchange`",
  };
}

/** What the room routing file gives the attention report. */
export interface RoomRoutingAttention {
  /** The room routing state files the resident core could not read and set aside. */
  unreadableRoomRouting?: readonly UnreadableRouting[] | null;
  /** Conversations whose agents' messages the exchange holds (Lervo ADE rooms, "Bounds"). */
  roomExchangeHeld?: readonly RoomExchangeHeldAttentionItemV1[] | null;
  /** Old records that have not become work records (ADR-0700). */
  workRecordsUnmoved?: readonly WorkRecordsUnmovedAttentionItemV1[] | null;
}

/** What the room routing file at `path` gives the attention report: files set aside, and holds. */
export async function readRoomRoutingAttention(
  path: string,
  now: Date,
  repositoryRoot: string,
): Promise<RoomRoutingAttention> {
  const [unreadableRoomRouting, held, unmoved] = await Promise.all([
    readUnreadableRouting(path, now),
    readHeldRouting(path, now).catch(() => null),
    readWorkMoveState(resolve(dirname(path), "work-move.json")),
  ]);
  return {
    unreadableRoomRouting,
    roomExchangeHeld: roomExchangeAttentionItems(held, repositoryRoot),
    workRecordsUnmoved: workMoveAttentionItems(unmoved, repositoryRoot),
  };
}
