// Why the core could not start an agent's session for a call (pli_4754061d): the session host
// reports only the code of a delivery that failed, such as `workspace_start_failed`, but the core
// that refused `room.join` knows the stage and its cause. It keeps the last refusal of each agent
// in each conversation for a short while, so the call's `plan.work.undelivered` can say which
// stage failed and why.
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
  private readonly kept = new Map<string, JoinFailure & { atMs: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Keeps why `room.join` refused the agent in the conversation. */
  note(workspaceId: string, agentId: string, error: unknown): void {
    const details = error instanceof CommandFailure ? error.details : {};
    const stage = codeOf(details.stage);
    const cause = codeOf(details.cause) ?? (stage === null ? null : codeOf(errorCode(error)));
    const id = key(workspaceId, agentId);
    this.kept.delete(id);
    this.kept.set(id, { stage, cause, atMs: this.now() });
    for (const old of this.kept.keys()) {
      if (this.kept.size <= MAXIMUM_KEPT) break;
      this.kept.delete(old);
    }
  }

  /** The agent's last refusal in the conversation, while it is recent; it is not given twice. */
  take(workspaceId: string, agentId: string): JoinFailure | null {
    const id = key(workspaceId, agentId);
    const kept = this.kept.get(id);
    this.kept.delete(id);
    if (kept === undefined || this.now() - kept.atMs > KEPT_MS) return null;
    return { stage: kept.stage, cause: kept.cause };
  }
}
