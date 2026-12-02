// The loop rule for work one agent sends between its own conversations (ADR-0698). Each direction
// is counted apart: A to B is a repeat only if B has sent something since the last A to B.
import type { SendDirection } from "./room-send-types.js";

/** The repeats in one direction that go out; each later one is held. */
export const LOOP_REPEATS = 3;
/** How long a repeat is held, and how long a direction stays counted without a send. */
export const LOOP_MS = 60 * 60 * 1000;

/** One send from one of an agent's conversations to another. */
export interface SelfSend {
  readonly agentId: string;
  readonly from: string;
  readonly to: string;
}

const same = (direction: SendDirection, send: SelfSend): boolean =>
  direction.agentId === send.agentId && direction.from === send.from && direction.to === send.to;

const expired = (direction: SendDirection, atMs: number): boolean =>
  atMs - Date.parse(direction.lastAt) > LOOP_MS;

/** Whether `send`, recorded at `atMs`, has to be held. */
export function isLoop(
  directions: readonly SendDirection[],
  send: SelfSend,
  atMs: number,
): boolean {
  const known = directions.find((direction) => same(direction, send));
  return (
    known !== undefined && !expired(known, atMs) && known.answered && known.repeats >= LOOP_REPEATS
  );
}

/** Counts one more hold in the direction of `send`, and answers how many it has now. */
export function holdDirection(
  directions: readonly SendDirection[],
  send: SelfSend,
): { directions: SendDirection[]; holds: number } {
  let holds = 1;
  const next = directions.map((direction) => {
    if (!same(direction, send)) return direction;
    holds = direction.holds + 1;
    return { ...direction, holds };
  });
  return { directions: next, holds };
}

/**
 * The directions once `send` counts. `recordedMs` is when it was recorded and `atMs` when it went
 * out, so the time it was held never counts as an hour without sends.
 */
export function countSend(
  directions: readonly SendDirection[],
  send: SelfSend,
  recordedMs: number,
  atMs: number,
): SendDirection[] {
  const known = directions.find((direction) => same(direction, send));
  const lastAt = new Date(atMs).toISOString();
  const started = known === undefined || expired(known, recordedMs);
  const counted: SendDirection = started
    ? { ...send, lastAt, answered: false, repeats: 0, holds: 0 }
    : {
        ...known,
        lastAt,
        answered: false,
        repeats: known.repeats + (known.answered ? 1 : 0),
      };
  return [
    ...directions
      .filter((direction) => direction !== known)
      // What the sending conversation says answers every send that reached it.
      .map((direction) =>
        direction.agentId === send.agentId && direction.to === send.from
          ? { ...direction, answered: true }
          : direction,
      ),
    counted,
  ];
}

/**
 * The directions left after someone spoke in `workspaceId`: the owner, whose `agentId` is null,
 * or an agent. A direction's own agent never starts its own count over.
 */
export function spokeIn(
  directions: readonly SendDirection[],
  workspaceId: string,
  agentId: string | null,
): SendDirection[] {
  return directions.filter((direction) => !startsOver(direction, workspaceId, agentId));
}

/** Whether someone speaking in `workspaceId` starts the direction's count over. */
export function startsOver(
  direction: Pick<SendDirection, "agentId" | "from" | "to">,
  workspaceId: string,
  agentId: string | null,
): boolean {
  return (
    direction.agentId !== agentId &&
    (direction.from === workspaceId || direction.to === workspaceId)
  );
}

/** The directions still counted at `atMs`; one that holds a send stays. */
export function keptDirections(
  directions: readonly SendDirection[],
  holding: readonly SelfSend[],
  atMs: number,
): SendDirection[] {
  return directions.filter(
    (direction) => !expired(direction, atMs) || holding.some((send) => same(direction, send)),
  );
}
