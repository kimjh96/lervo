// Why the core could not start an agent's session for a call (pli_4754061d): the session host
// reports only the code of a delivery that failed, such as `workspace_start_failed`, but the core
// that refused `room.join` knows the stage and its cause. It keeps the last refusal of each agent
// in each conversation for a short while, so the call's `plan.work.undelivered` can say which
// stage failed and why. A join that succeeds since forgets it, and a report with another code
// takes nothing from it.
import { CommandFailure, errorCode } from "./command-error-output.js";

/** How long a refusal may be taken for the delivery report that follows it. */
const KEPT_MS = 5 * 60 * 1000;
/** A bound, so many failing joins cannot grow the note. */
const MAXIMUM_KEPT = 64;
const CODE = /^[a-z][a-z0-9_]{0,63}$/u;

/** The stage of a start that failed, and the code of its cause; each null when not known. */
export interface JoinFailure {
  readonly stage: string | null;
  readonly cause: string | null;
}

const key = (workspaceId: string, agentId: string) => `${workspaceId} ${agentId}`;
const codeOf = (value: unknown) => (typeof value === "string" && CODE.test(value) ? value : null);

export class RoomJoinFailures {
  private readonly kept = new Map<string, JoinFailure & { code: string; atMs: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Keeps why `room.join` refused the agent in the conversation. */
  note(workspaceId: string, agentId: string, error: unknown): void {
    const details = error instanceof CommandFailure ? error.details : {};
    const stage = codeOf(details.stage);
    const cause = codeOf(details.cause);
    const id = key(workspaceId, agentId);
    this.kept.delete(id);
    this.kept.set(id, { stage, cause, code: errorCode(error), atMs: this.now() });
    for (const old of this.kept.keys()) {
      if (this.kept.size <= MAXIMUM_KEPT) break;
      this.kept.delete(old);
    }
  }

  /** The agent joined the conversation since, so an earlier refusal says nothing of what follows. */
  forget(workspaceId: string, agentId: string): void {
    this.kept.delete(key(workspaceId, agentId));
  }

  /**
   * The agent's last refusal in the conversation, when it is recent and was refused with `code`,
   * the code the delivery failed with; it is not given twice.
   */
  take(workspaceId: string, agentId: string, code: string): JoinFailure | null {
    const id = key(workspaceId, agentId);
    const kept = this.kept.get(id);
    this.kept.delete(id);
    if (kept === undefined || kept.code !== code || this.now() - kept.atMs > KEPT_MS) return null;
    return { stage: kept.stage, cause: kept.cause };
  }
}

/** `join` that notes each refusal of an agent in a conversation, and forgets it once one succeeds. */
export function notingJoinFailures<Room, Result>(
  join: (arguments_: Record<string, unknown>, room?: Room) => Promise<Result>,
  failures: RoomJoinFailures,
): (arguments_: Record<string, unknown>, room?: Room) => Promise<Result> {
  return async (arguments_, room) => {
    const { workspaceId, agentId } = arguments_;
    const known = typeof workspaceId === "string" && typeof agentId === "string";
    try {
      const result = await join(arguments_, room);
      if (known) failures.forget(workspaceId, agentId);
      return result;
    } catch (error) {
      if (known) failures.note(workspaceId, agentId, error);
      throw error;
    }
  };
}
