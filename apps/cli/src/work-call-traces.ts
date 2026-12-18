// What became of each call the work records ask for at a look (ADR-0700, pli_14bd4574): it went out,
// or why it did not. A call held back is otherwise silent, so a late or missed turn could be traced
// only from the core's memory, which ends with it. Each outcome of a call's revision is said once.
import type { WorkCall } from "@lervo/repository-knowledge";

import { readFailureLine } from "./work-save-failures.js";

/**
 * Why a call did not go out at a look. `no_conversation`: its conversation could not be loaded.
 * `queued`: another call of the same agent went out at this look. `running`: a turn of the agent
 * runs, and the call is offered to it. `held_end`: an ended turn of the agent still waits for what it
 * started. `end_unjudged`: a turn of the agent ended and its end is not judged yet; the step that
 * judges it gives the call out. `writing`: the turn that made the change is still writing, and its
 * last words go with it.
 * `failed`: its look threw, and the error is said with it; the call is looked at again at the next
 * look, and the calls after it are looked at in this one. `stop_unsaved`: the owner's stop of the
 * agent could not be saved, and nothing starts for it until the owner writes.
 */
export type WorkCallHold =
  | "no_conversation"
  | "queued"
  | "running"
  | "held_end"
  | "end_unjudged"
  | "stop_unsaved"
  | "writing"
  | "failed";

/**
 * What became of the offer to a running turn. `offered`: written now. `kept`: written before.
 * `own_change`: the agent made the change itself. `own_record`: the turn is for the record.
 * `no_offers`: nothing takes offers here. `no_digest`: the session's digest is unknown. `writing`: as
 * for {@link WorkCallHold}. `failed`: it could not be written, and the failure is logged.
 */
export type WorkOfferOutcome =
  | "offered"
  | "kept"
  | "own_change"
  | "own_record"
  | "no_offers"
  | "no_digest"
  | "writing"
  | "failed";

export interface WorkCallTrace {
  readonly call: Pick<WorkCall, "itemId" | "revision" | "agent">;
  readonly outcome: "given" | WorkCallHold;
  /**
   * The digest of the session the outcome is about: the one given the turn, the running or held
   * one, or the one still writing. Null when there is none or its digest is unknown.
   */
  readonly session: string | null;
  readonly offer?: WorkOfferOutcome;
  /** Why the look of a `failed` call threw. */
  readonly error?: unknown;
}

/** The outcomes this process remembers having said; the oldest are forgotten past it. */
const TRACES_KEPT = 1_024;

/**
 * `work_call_given` or `work_call_held reason=<hold>`, with `item=`, `revision=`, `agent=`,
 * `session=<digest>|none`, `offer=` for a running turn, and for a failed look `error=` and its causes
 * as {@link readFailureLine} says them. No words, no session ID, and no path.
 */
export function workCallTraceLine({ call, outcome, session, offer, error }: WorkCallTrace): string {
  const line = [
    outcome === "given" ? "work_call_given" : `work_call_held reason=${outcome}`,
    `item=${call.itemId}`,
    `revision=${call.revision}`,
    `agent=${call.agent.agentId}`,
    `session=${session ?? "none"}`,
    ...(offer === undefined ? [] : [`offer=${offer}`]),
  ].join(" ");
  return outcome === "failed" ? readFailureLine(line, error) : line;
}

/** An outcome as a look finds it: the session by its ID, which never leaves this process. */
export interface WorkCallNote extends Omit<WorkCallTrace, "session"> {
  readonly sessionId: string | null;
}

export class WorkCallTraces {
  private readonly said = new Set<string>();

  constructor(
    private readonly say: ((trace: WorkCallTrace) => void) | undefined,
    /** The digest of a session, read only for an outcome that is said. */
    private readonly digestOf: (sessionId: string) => Promise<string | null>,
  ) {}

  /** Says the outcome unless the same outcome of the same revision was said before. */
  async note({ call, outcome, sessionId, offer, error }: WorkCallNote): Promise<void> {
    if (this.say === undefined) return;
    // An offer kept from an earlier look is the same outcome as the offer that wrote it.
    const offered = offer === "kept" ? "offered" : (offer ?? "");
    const key = `${call.itemId}@${call.revision} ${outcome} ${sessionId ?? ""} ${offered}`;
    if (this.said.has(key)) return;
    this.said.add(key);
    if (this.said.size > TRACES_KEPT) this.said.delete(this.said.values().next().value!);
    // A digest that cannot be read is unknown, and the outcome is said without it.
    const session = sessionId === null ? null : await this.digestOf(sessionId).catch(() => null);
    this.say({
      call,
      outcome,
      session,
      ...(offer === undefined ? {} : { offer }),
      ...(outcome === "failed" ? { error } : {}),
    });
  }
}
