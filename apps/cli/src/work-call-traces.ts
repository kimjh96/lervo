// What became of each call the work records ask for at a look (ADR-0700, pli_14bd4574): it went out,
// or why it did not. A call held back is otherwise silent, so a late or missed turn could be traced
// only from the core's memory, which ends with it. Each change of a call's outcome is said, with how
// long the call has waited and what it did before (pli_85032d49): on 2026-12-18 pli_90a64ee6@4 was
// said queued once and given 55 minutes later, and nothing said why it waited between. A call is
// followed by the revision that made it, so a later change that makes no call keeps its wait.
import type { WorkCall, WorkCallAbsence } from "@lervo/repository-knowledge";

import { readFailureLine } from "./work-save-failures.js";
import type { OfferKept } from "./work-turn-offers.js";

/**
 * Why a call did not go out at a look. `no_conversation`: its conversation could not be loaded.
 * `queued`: another call of the same agent went out at this look. `running`: a turn of the agent
 * runs, and the call is offered to it. `held_end`: an ended turn of the agent still waits for what it
 * started. `end_unjudged`: a turn of the agent ended and its end is not judged yet; the step that
 * judges it gives the call out. `writing`: the turn that made the change is still writing, and its
 * last words go with it.
 * `failed`: its look threw, and the error is said with it; the call is looked at again at the next
 * look, and the calls after it are looked at in this one. `stop_unsaved`: the owner's stop of the
 * agent could not be saved, and nothing starts for it until the owner writes. `memory`: this computer
 * is critically short of memory, or was, and turns start one after another (turn-memory-gate.ts).
 */
export type WorkCallHold =
  | "no_conversation"
  | "queued"
  | "running"
  | "held_end"
  | "end_unjudged"
  | "stop_unsaved"
  | "memory"
  | "writing"
  | "failed";

/**
 * What became of the offer to a running turn. `offered`: written now. `kept`: written before.
 * `full`: not written, as the turn has as many untold calls as it may; a later look offers it again.
 * `own_change`: the agent made the change itself. `own_record`: the turn is for the record.
 * `no_offers`: nothing takes offers here. `no_digest`: the session's digest is unknown. `writing`: as
 * for {@link WorkCallHold}. `failed`: it could not be written, and the failure is logged.
 */
export type WorkOfferOutcome =
  OfferKept | "own_change" | "own_record" | "no_offers" | "no_digest" | "writing" | "failed";

/**
 * Why a call a look found before is not pending now, as the records decide it; `unknown` when they
 * list it as pending though the look did not.
 */
export type WorkCallLeft = WorkCallAbsence | "unknown";

type CallKey = Pick<WorkCall, "itemId" | "revision">;

export interface WorkCallTrace {
  readonly call: WorkCall;
  /** `left`: the call is no longer pending, for the reason `left` names. */
  readonly outcome: "given" | WorkCallHold | "left";
  /**
   * The digest of the session the outcome is about: the one given the turn, the running or held
   * one, or the one still writing. Null when there is none or its digest is unknown.
   */
  readonly session: string | null;
  readonly offer?: WorkOfferOutcome;
  /** Why the look of a `failed` call threw. */
  readonly error?: unknown;
  /** For `queued`: the call of the same agent that went out ahead of it at this look. */
  readonly behind?: CallKey;
  /** For `left`: why the call is no longer pending. */
  readonly left?: WorkCallLeft;
  /**
   * Whole seconds since the change of its record that made the call; null when unknown, as when the
   * records no longer say when that change was written.
   */
  readonly waitedS: number | null;
  /** The outcome said before this one for the call, and for how many whole seconds it held. */
  readonly after?: { readonly outcome: string; readonly forS: number };
}

/** The calls this process follows; the oldest is forgotten past it. */
const CALLS_FOLLOWED = 1_024;

/** A call that left for one of these never comes back: its revision is over. */
const OVER: ReadonlySet<WorkCallLeft> = new Set(["gone", "changed", "not_open", "called"]);

/** How an outcome is named in another line's `after=`: `left` with its reason. */
const labelOf = ({ outcome, left }: Pick<WorkCallTrace, "outcome" | "left">): string =>
  outcome === "left" ? `left_${left ?? "unknown"}` : outcome;

/**
 * `work_call_given`, `work_call_held reason=<hold>`, or `work_call_left reason=<why>`, with `item=`,
 * `revision=`, `agent=`, `session=<digest>|none` unless it left, `offer=` for a running turn,
 * `behind=<item>@<revision>` for a queued one, `waited=<s>s|unknown`, and `after=<outcome>/<s>s`
 * once the call had another outcome; for a failed look `error=` and its causes as
 * {@link readFailureLine} says them. No words, no session ID, and no path.
 */
export function workCallTraceLine(trace: WorkCallTrace): string {
  const { call, outcome, session, offer, error, behind, left, waitedS, after } = trace;
  const head =
    outcome === "given"
      ? "work_call_given"
      : outcome === "left"
        ? `work_call_left reason=${left ?? "unknown"}`
        : `work_call_held reason=${outcome}`;
  const line = [
    head,
    `item=${call.itemId}`,
    `revision=${call.revision}`,
    `agent=${call.agent.agentId}`,
    ...(outcome === "left" ? [] : [`session=${session ?? "none"}`]),
    ...(offer === undefined ? [] : [`offer=${offer}`]),
    ...(behind === undefined ? [] : [`behind=${behind.itemId}@${behind.revision}`]),
    `waited=${waitedS === null ? "unknown" : `${waitedS}s`}`,
    ...(after === undefined ? [] : [`after=${after.outcome}/${after.forS}s`]),
  ].join(" ");
  return outcome === "failed" ? readFailureLine(line, error) : line;
}

/** An outcome as a look finds it: the session by its ID, which never leaves this process. */
export interface WorkCallNote extends Omit<
  WorkCallTrace,
  "session" | "waitedS" | "after" | "left"
> {
  readonly sessionId: string | null;
  /** The repository whose records ask for the call. */
  readonly root: string;
  /**
   * When the change of its record that made the call was written; a time that does not parse when
   * the records no longer say. A call followed already keeps the time it was first found with.
   */
  readonly dueAt: string;
}

/** A call this process followed, with the outcome it said last. */
interface Followed {
  readonly root: string;
  readonly call: WorkCallTrace["call"];
  readonly dueAt: string;
  /** What decides a new line: the outcome with its session, offer, and the call ahead of it. */
  readonly key: string;
  readonly label: string;
  readonly sinceMs: number;
}

/** A call by the revision that made it: a change that makes no call keeps it the same call. */
const followKey = ({ itemId, made, agent }: WorkCall): string =>
  `${itemId}@${made} ${agent.agentId} ${agent.workspaceId}`;

export class WorkCallTraces {
  private readonly followed = new Map<string, Followed>();

  constructor(
    private readonly say: ((trace: WorkCallTrace) => void) | undefined,
    /** The digest of a session, read only for an outcome that is said. */
    private readonly digestOf: (sessionId: string) => Promise<string | null>,
    private readonly now: () => string,
  ) {}

  /** Says the outcome unless it is the outcome said last for the same call. */
  async note(note: WorkCallNote): Promise<void> {
    if (this.say === undefined) return;
    const { call, outcome, sessionId, offer, error, behind, root, dueAt } = note;
    // An offer kept from an earlier look is the same outcome as the offer that wrote it.
    const offered = offer === "kept" ? "offered" : (offer ?? "");
    const ahead = behind === undefined ? "" : `${behind.itemId}@${behind.revision}`;
    const key = `${outcome} ${sessionId ?? ""} ${offered} ${ahead}`;
    const timing = this.follow({ root, call, dueAt, key, label: outcome });
    if (timing === null) return;
    // A digest that cannot be read is unknown, and the outcome is said without it.
    const session = sessionId === null ? null : await this.digestOf(sessionId).catch(() => null);
    this.say({
      call,
      outcome,
      session,
      ...(offer === undefined ? {} : { offer }),
      ...(outcome === "failed" ? { error } : {}),
      ...(behind === undefined ? {} : { behind }),
      ...timing,
    });
  }

  /**
   * The look of `root` listed `pending`: each call followed there that is not among them left,
   * and is said once with why, as `why` reads it from the same records. A call given and then
   * delivered leaves without a line, as its given line said it went out.
   */
  looked(
    root: string,
    pending: readonly WorkCall[],
    why: (call: WorkCall) => WorkCallAbsence | null,
  ): void {
    if (this.say === undefined) return;
    const listed = new Set(pending.map(followKey));
    for (const [id, followed] of [...this.followed]) {
      if (followed.root !== root || listed.has(id)) continue;
      const left = why(followed.call) ?? "unknown";
      if (left === "called" && followed.label === "given") {
        this.followed.delete(id);
        continue;
      }
      const label = labelOf({ outcome: "left", left });
      const timing = this.follow({ ...followed, key: label, label });
      // A call whose revision is over is said once and then forgotten.
      if (OVER.has(left)) this.followed.delete(id);
      if (timing !== null)
        this.say({ call: followed.call, outcome: "left", session: null, left, ...timing });
    }
  }

  /**
   * Keeps the call's outcome, and the timing for a line when it changed; null when it did not. A
   * call followed again moves to the end, so the one forgotten past the bound is the stalest.
   */
  private follow(next: Omit<Followed, "sinceMs">): Pick<WorkCallTrace, "waitedS" | "after"> | null {
    const id = followKey(next.call);
    const before = this.followed.get(id);
    if (before?.key === next.key) return null;
    const nowMs = Date.parse(this.now());
    // The time of the change that made the call never changes; the one found first is kept, as a
    // later change that makes no call leaves the records without it.
    const kept = before?.dueAt;
    const dueAt = kept !== undefined && !Number.isNaN(Date.parse(kept)) ? kept : next.dueAt;
    this.followed.delete(id);
    this.followed.set(id, { ...next, dueAt, sinceMs: nowMs });
    if (this.followed.size > CALLS_FOLLOWED)
      this.followed.delete(this.followed.keys().next().value!);
    const dueMs = Date.parse(dueAt);
    return {
      waitedS: Number.isNaN(dueMs) || Number.isNaN(nowMs) ? null : seconds(nowMs - dueMs),
      ...(before === undefined
        ? {}
        : { after: { outcome: before.label, forS: seconds(nowMs - before.sinceMs) } }),
    };
  }
}

const seconds = (ms: number): number => Math.max(0, Math.round(ms / 1_000));
