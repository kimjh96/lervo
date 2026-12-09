import { PLAN_ITEM_ID } from "./plan-ledger.js";
import { liftsOwnProblem } from "./work-record-closed-review.js";

/**
 * ADR-0700: one record for one piece of work. A change to a record calls an agent; text never does.
 * This module holds the record and its fold; work-record-links.ts reads how records stand to each
 * other. It decides nothing.
 */
export interface WorkAgent {
  readonly kind: "agent";
  readonly agentId: string;
  /** The conversation that does the work, so two conversations of one agent never both do it. */
  readonly workspaceId: string;
}
/**
 * Who asks for work, holds it, or takes its result: an agent, the owner, or Lervo itself, for work
 * one of its own checks opens and closes (ADR-0726 decision 4). Lervo is read before it is written:
 * a release that reads it ships before one that opens work as it, so no reader keys it as an agent.
 */
export type WorkParty = WorkAgent | { readonly kind: "owner" } | { readonly kind: "lervo" };
export const OWNER: WorkParty = Object.freeze({ kind: "owner" });
export const LERVO: WorkParty = Object.freeze({ kind: "lervo" });

/** How a party is named in a line: an agent by its ID. */
export function partyName(party: WorkParty): string {
  return party.kind === "owner" ? "the owner" : party.kind === "lervo" ? "Lervo" : party.agentId;
}

export type WorkVerdict = "approve" | "problem";

export interface WorkResult {
  readonly commit: string | null;
  readonly branch: string | null;
  readonly verdict: WorkVerdict | null;
  /** Finds the final message in its transcript; the record holds no text. */
  readonly messageDigest: string | null;
}

/** `aside` ends the work but leaves the plan item open, with no worker. */
export type WorkState = "open" | "done" | "cancelled" | "aside";

export interface WorkRecord {
  readonly itemId: string;
  /** One more than the change before it; a change from an older copy never applies. */
  readonly revision: number;
  readonly title: string;
  readonly doneWhen: string;
  readonly requester: WorkParty;
  readonly worker: WorkAgent;
  /** Whose move it is. */
  readonly with: WorkParty;
  /** The record the requester was working on when it assigned this one. */
  readonly parentId: string | null;
  /** Records that must end first, beside the work assigned under this one. */
  readonly after: readonly string[];
  readonly state: WorkState;
  readonly result: WorkResult | null;
  /** The worker was given the record once more and has brought nothing new since. */
  readonly again: boolean;
  /** Who was asked, and who handed the record over, since anything new came. */
  readonly askedOf: readonly WorkParty[];
  readonly handedBy: readonly WorkParty[];
  /** Who sent the record back, and the last commit that was new then, if any. */
  readonly sentBack: {
    readonly commit: string | null;
    readonly by: readonly WorkParty[];
  } | null;
  /** A question waits for its answer. */
  readonly question: boolean;
  /** A problem below, or the owner's word: its worker is called although it waits for work. */
  readonly urgent: boolean;
  /**
   * Whose move it was when the owner stopped it: only a turn the owner's next message starts may
   * take it up again.
   */
  readonly stopped: WorkAgent | null;
  /** The record whose result this one reviews. */
  readonly reviews: string | null;
  /** Every verdict this review gave; one stays also when the review is sent back or dropped. */
  readonly verdicts: readonly {
    readonly by: WorkAgent;
    readonly verdict: WorkVerdict;
    readonly commit: string | null;
    readonly at: string;
  }[];
  /** The latest revision that calls whoever has the move. */
  readonly callRevision: number;
  readonly createdAt: string;
}

export type WorkCause =
  | "assigned"
  | "added"
  | "done"
  | "asked"
  | "answered"
  | "returned"
  | "again"
  | "up"
  | "ready"
  | "problem"
  | "stopped"
  | "limited"
  | "dropped"
  | "handed"
  | "gone"
  | "closed"
  /** ADR-0737: the worker made its record wait for another record. */
  | "waits_for"
  /** ADR-0737: an owner-held result closed because its approved commit is on the default branch. */
  | "landed";

export interface WorkChange {
  readonly record: WorkRecord;
  readonly cause: WorkCause;
  /** Who made the change: the agent whose move or turn it was, or the owner. */
  readonly by: WorkParty;
  /** When it was written; the store adds it. */
  readonly occurredAt?: string;
  /** The owner's message that made the change. */
  readonly message?: { readonly id: string };
}

/** A call no session took. A `final` one is offered again only by a later revision. */
export interface WorkUndelivered {
  readonly revision: number;
  readonly code: string;
  readonly final: boolean;
}

/** May already be written, the owner stopped it, or it is the owner's own: never offered by itself. */
const FINAL_CODES: ReadonlySet<string> = new Set(["unknown", "owner_stopped", "message_returned"]);

/**
 * Why an agent's conversation starts nothing: the owner stopped it, a usage limit is reached, or it
 * is gone.
 */
export interface WorkHold {
  readonly agentId: string;
  readonly workspaceId: string;
  readonly reason: "stopped" | "limited" | "gone";
  /** The reset time the provider named, for `limited` only; null when it named none. */
  readonly until: string | null;
  /** The provider whose account met the limit, for `limited` only; absent when it was not known. */
  readonly provider?: string;
  /** Which of the owner's messages came before this stop could not be kept. */
  readonly unordered?: true;
}

/**
 * Why a wait ended, as its event says: the core's own wait for background work ends by `watch`,
 * `timeout`, or `turn`; a wait the agent handed Lervo (ADR-0730) by `met`, `timeout`, or `lost`.
 */
export type WorkWaitEnd = "watch" | "timeout" | "turn" | "met" | "lost";

/** What a handed wait waits for: a program Lervo runs apart from the session, or a time. */
export type HandedWaitKind = "run" | "time";

/** How a handed program ended: its exit code, or the signal that ended it. */
export interface HandedWaitExit {
  readonly exitCode: number | null;
  readonly signal: string | null;
}

const WAIT_ENDS: ReadonlySet<string> = new Set(["watch", "timeout", "turn", "met", "lost"]);
const isWaitEnd = (ended: string | null): boolean => ended !== null && WAIT_ENDS.has(ended);

/**
 * pli_cd30d7e1: the worker's turn ended while commands or subagents it started still run, such as a
 * watch on its own checks. While the wait holds, rule 2 does not judge that end. IDs and times only.
 */
export interface WorkWait {
  readonly agent: WorkAgent;
  readonly since: string;
  /** The deadline, never more than the longest wait after `since`. */
  readonly until: string;
  /** The record's revision when the wait began. */
  readonly revision: number;
  /**
   * Null while it holds. Besides its event's reasons, `left`: the record left the worker; `called`:
   * a later call on the record reached the worker. Neither is written; the fold reads them.
   */
  readonly ended: WorkWaitEnd | "left" | "called" | null;
  /** The revision its end's own change left, so that call can say why it came; else null. */
  readonly endedAt: number | null;
  /** How many of the core's own waits the record has had; a handed wait does not count. */
  readonly count: number;
  /** What a wait the agent handed Lervo waits for; null for the core's own wait (ADR-0730). */
  readonly on: HandedWaitKind | null;
  /** How a handed program ended, once its end says so; else null. */
  readonly exit: HandedWaitExit | null;
}

export type WorkLedgerEvent =
  | { readonly type: "plan.work.changed"; readonly payload: WorkChange }
  | {
      /** A wait began, with `ended` null, or ended for its reason. */
      readonly type: "plan.work.waiting";
      readonly payload: {
        readonly itemId: string;
        readonly agentId: string;
        readonly workspaceId: string;
        readonly since: string;
        readonly until: string;
        readonly ended: WorkWaitEnd | null;
        /** At the start, the record's revision; at the end, the one its change left, or null. */
        readonly revision: number | null;
        /** Absent for the core's own wait; what a handed wait waits for (ADR-0730). */
        readonly on?: HandedWaitKind;
        /** With a `met` or `timeout` end of a `run` wait only. */
        readonly exitCode?: number | null;
        readonly signal?: string | null;
      };
    }
  | {
      readonly type: "plan.work.called";
      readonly payload: {
        readonly itemId: string;
        readonly revision: number;
        readonly providerSessionDigest?: string | null;
        /** The agent whose words the delivered turn carried, when the core named it. */
        readonly fromAgentId?: string;
        /** With `fromAgentId`: `sha256:` and the digest of the turn's text, white space folded. */
        readonly textDigest?: string;
      };
    }
  | {
      readonly type: "plan.work.undelivered";
      readonly payload: {
        readonly itemId: string;
        readonly revision: number;
        readonly code: string;
        /** The stage of the agent's start that failed, and its cause, when the core refused it. */
        readonly stage?: string;
        readonly cause?: string;
      };
    }
  | {
      readonly type: "plan.work.held";
      readonly payload: {
        readonly agentId: string;
        readonly workspaceId: string;
        readonly reason: WorkHold["reason"] | null;
        readonly until: string | null;
        readonly unordered?: true;
        readonly provider?: string;
      };
    }
  | {
      /** The names in an agent's last turn that an open record backed, each with that record. */
      readonly type: "plan.work.backed";
      readonly payload: {
        readonly agentId: string;
        readonly workspaceId: string;
        readonly backed: readonly { readonly agentId: string; readonly itemId: string }[];
        readonly itemId: string | null;
        readonly providerSessionDigest: string | null;
      };
    }
  | {
      /** The state of a record its holder was last shown, written only when it changes (ADR-0737). */
      readonly type: "plan.work.shown";
      readonly payload: WorkShown & { readonly itemId: string; readonly occurredAt?: string };
    }
  | {
      /**
       * A head pushed for a record with no result commit, with `landedRevision` null, or that head
       * on the default branch and the revision whose call says so (ADR-0789).
       */
      readonly type: "plan.work.pushed";
      readonly payload: WorkPushedHead & {
        readonly itemId: string;
        readonly landedRevision: number | null;
        readonly occurredAt?: string;
      };
    }
  | {
      /** The records an agent named as its next steps; empty when it named none (pli_a0cabb24). */
      readonly type: "plan.work.next";
      readonly payload: {
        readonly agentId: string;
        readonly workspaceId: string;
        readonly next: readonly string[];
        readonly itemId: string | null;
        readonly providerSessionDigest: string | null;
        readonly occurredAt?: string;
      };
    }
  | {
      /** The names in an agent's last turn that no open record backed; empty clears them. */
      readonly type: "plan.work.unbacked";
      readonly payload: {
        readonly agentId: string;
        readonly workspaceId: string;
        readonly named: readonly string[];
        readonly itemId: string | null;
        readonly providerSessionDigest: string | null;
      };
    };

export interface WorkLedger {
  readonly records: ReadonlyMap<string, WorkRecord>;
  /** The latest revision of each record that reached its session. */
  readonly called: ReadonlyMap<string, number>;
  /**
   * The last call each session took, by the digest of its provider session: what its turn is for.
   * The session that took one last is the last.
   */
  readonly sessions: ReadonlyMap<string, { readonly itemId: string; readonly revision: number }>;
  readonly undelivered: ReadonlyMap<string, WorkUndelivered>;
  /** Who made each record's last change. */
  readonly causedBy: ReadonlyMap<string, WorkParty>;
  /**
   * By `answeredKey`: the revision of each party's last answer to a record, a change of an
   * {@link ANSWER_CAUSES} cause, so a list shows every problem given since its holder last answered
   * it. A wait, a question, or a step given under it answers nothing (pli_dddb9e67, Orin #1588).
   */
  readonly answered: ReadonlyMap<string, number>;
  /**
   * By record: its newest {@link PROBLEMS_REMEMBERED} changes that gave it a problem, a call of cause
   * `problem` or a review's own problem verdict, oldest first. A list checks each one since its
   * holder last answered for a kept reason, so a host that lost one reason of two still says so
   * (Orin, #1588).
   */
  readonly problemsGiven: ReadonlyMap<string, readonly WorkProblemGiven[]>;
  /**
   * The records whose last change an agent made for the owner (ADR-0765, `changedForOwner`). Item
   * IDs only; read from the record before and after each change, so no event carries it.
   */
  readonly forOwner: ReadonlySet<string>;
  /**
   * By the digest of a delivered turn's text: the agent whose words it carried, as the core named
   * it when it made the turn (pli_79b5ffe8). Never read from the text itself.
   */
  readonly deliveredFrom: ReadonlyMap<string, string>;
  /** What each record's last change was, such as `answered` or `problem` (ADR-0726). */
  readonly causes: ReadonlyMap<string, WorkCause>;
  /** When each record last changed. */
  readonly changedAt: ReadonlyMap<string, string>;
  /** How many results each record was given: changes from no result to one, in order. */
  readonly resultsGiven: ReadonlyMap<string, number>;
  /**
   * By review: for each of its verdicts, the number of the reviewed record's result it speaks of,
   * counted as `resultsGiven` counts: the result present when it was said, or else the next one.
   * Order, never a clock, says which result a verdict is about.
   */
  readonly resultOfVerdict: ReadonlyMap<string, readonly number[]>;
  readonly holds: ReadonlyMap<string, WorkHold>;
  /** The change each of the owner's messages made, so one is recorded once. */
  readonly messages: ReadonlyMap<string, { readonly itemId: string; readonly revision: number }>;
  /**
   * By party: the agents its last turn named that no open record linked to it, until its next turn
   * ends. Agent IDs only.
   */
  readonly unbacked: ReadonlyMap<string, readonly string[]>;
  /**
   * By party: what its own changes called since its last turn ended, newest last, at most
   * {@link MAXIMUM_REACHED}. A turn's names are backed by these only (pli_98605844).
   */
  readonly reached: ReadonlyMap<string, readonly WorkReach[]>;
  /** By record: its last wait, held or ended (work-record-waits.ts). */
  readonly waits: ReadonlyMap<string, WorkWait>;
  /**
   * The questions for the owner that are records of their own: those first written `asked`. The
   * answer ends them (work-record-questions.ts). Item IDs only.
   */
  readonly questions: ReadonlySet<string>;
  /**
   * By provider session digest: the next steps its agent last named, and when (pli_a0cabb24). A
   * turn's end reads whether its session named them since the turn began.
   */
  readonly nextNamed: ReadonlyMap<string, WorkNextNamed>;
  /** By record: the state its holder was last shown (ADR-0737). */
  readonly shown: ReadonlyMap<string, WorkShown>;
  /** By record: the heads pushed for it, and the one whose landing last called its holder. */
  readonly pushed: ReadonlyMap<string, WorkPushed>;
  /** How many changes the fold has applied, in the store's order. */
  readonly changes: number;
  /** By record: the place of its last change in that order, so readers never compare clocks. */
  readonly changedOrder: ReadonlyMap<string, number>;
}

/** The waits of ADR-0737, in the order the first that holds is taken (work-record-wait-of.ts). */
export const RECORD_WAITS = ["owner", "record", "review", "handed", "approval", "landing"] as const;
export type RecordWait = (typeof RECORD_WAITS)[number];

/** What a record's holder was last shown: the record's revision and what it waited for. */
export interface WorkShown {
  readonly revision: number;
  readonly agentId: string;
  readonly workspaceId: string;
  readonly wait: RecordWait | null;
}

/** A commit a checkout pushed, and the remote ref it went to (ADR-0789). */
export interface WorkPushedHead {
  readonly commit: string;
  readonly ref: string;
}

/**
 * The heads pushed for a record while it had no result commit, newest last, at most
 * {@link MAXIMUM_PUSHED_HEADS}; the commits of older heads that bound dropped since the last landing;
 * the head whose landing last called its holder, with the revision of that call; and the commits
 * landings cleared, newest last. A landing clears the heads and the dropped commits and remembers
 * them, so each push calls once, even when a turn's end reads the claim that named it again
 * (ADR-0795). Dropped and cleared commits are each at most {@link MAXIMUM_CLEARED_HEADS}.
 */
export interface WorkPushed {
  readonly heads: readonly WorkPushedHead[];
  readonly dropped: readonly string[];
  readonly landed: (WorkPushedHead & { readonly revision: number }) | null;
  readonly cleared: readonly string[];
}

/** A record's pull request pushes a few heads; the oldest of more are dropped, never called. */
export const MAXIMUM_PUSHED_HEADS = 8;
/** The commits of the last few landings' heads, which a claim read again may name once more. */
export const MAXIMUM_CLEARED_HEADS = 4 * MAXIMUM_PUSHED_HEADS;

/** The next steps one session named, as records, and when; `next` is empty for "none". */
export interface WorkNextNamed {
  readonly next: readonly string[];
  readonly at: string;
}

/** A change that called an agent: the agent, the record, and when it was written. IDs only. */
export interface WorkReach {
  readonly agentId: string;
  readonly itemId: string;
  readonly at: string;
}

/** A turn calls few agents; the oldest of more are dropped, which can only leave a name unbacked. */
export const MAXIMUM_REACHED = 32;

export const EMPTY_WORK_LEDGER: WorkLedger = Object.freeze({
  records: new Map(),
  called: new Map(),
  sessions: new Map(),
  undelivered: new Map(),
  causedBy: new Map(),
  answered: new Map(),
  problemsGiven: new Map(),
  forOwner: new Set<string>(),
  deliveredFrom: new Map(),
  causes: new Map(),
  changedAt: new Map(),
  resultsGiven: new Map(),
  resultOfVerdict: new Map(),
  holds: new Map(),
  messages: new Map(),
  unbacked: new Map(),
  reached: new Map(),
  waits: new Map(),
  questions: new Set<string>(),
  nextNamed: new Map(),
  shown: new Map(),
  pushed: new Map(),
  changes: 0,
  changedOrder: new Map(),
});

export function partyKey(party: WorkParty): string {
  return party.kind === "agent" ? `${party.agentId}\0${party.workspaceId}` : party.kind;
}

/** The changes that answer a record: a result given, or one sent back. */
export const ANSWER_CAUSES: ReadonlySet<WorkCause> = new Set(["done", "returned"]);

/** The key of `party`'s last answer to `itemId` in `WorkLedger.answered`. */
export function answeredKey(itemId: string, party: WorkParty): string {
  return `${itemId}\0${partyKey(party)}`;
}

/** A change that gave a record a problem: its revision, and who gave it. */
export interface WorkProblemGiven {
  readonly revision: number;
  readonly by: WorkParty;
}

/**
 * The problems a record remembers. A host keeps fewer of a record's words than this (eight), so a
 * reason lost to that bound is always among the problems remembered and can be said lost.
 */
export const PROBLEMS_REMEMBERED = 16;

/** Whether a change gave its record a problem: a call for one, or a review's problem verdict. */
function givesProblem(
  current: WorkRecord | undefined,
  record: WorkRecord,
  cause: WorkCause,
): boolean {
  if (cause === "problem") return true;
  const said = record.verdicts.slice(current?.verdicts.length ?? 0);
  return said.some(({ verdict }) => verdict === "problem");
}

export function sameParty(left: WorkParty, right: WorkParty): boolean {
  return partyKey(left) === partyKey(right);
}

export function sameAgent(left: WorkParty, right: WorkParty): boolean {
  return left.kind === "agent" && right.kind === "agent" && left.agentId === right.agentId;
}

/** A wait began, or ended for its reason; an end that is not of the wait it names changes nothing. */
function foldWait(
  waits: Map<string, WorkWait>,
  payload: Extract<WorkLedgerEvent, { type: "plan.work.waiting" }>["payload"],
): void {
  const { itemId, agentId, workspaceId, since, until, ended } = payload;
  const before = waits.get(itemId);
  const revision = payload.revision ?? 0;
  const on = payload.on ?? null;
  if (ended === null) {
    const agent: WorkAgent = { kind: "agent", agentId, workspaceId };
    // A handed wait is the agent's own act, so only the core's own waits count (ADR-0730).
    const count = (before?.count ?? 0) + (on === null ? 1 : 0);
    waits.set(itemId, {
      agent,
      since,
      until,
      revision,
      ended,
      endedAt: null,
      count,
      on,
      exit: null,
    });
  } else if (before?.since === since && before.on === on && !isWaitEnd(before.ended)) {
    // A written end replaces one the fold inferred from its own change, as a climb that ran out.
    const { exitCode, signal } = payload;
    const exit = exitCode === undefined || signal === undefined ? null : { exitCode, signal };
    waits.set(itemId, { ...before, ended, endedAt: payload.revision, exit });
  }
}

/** The steps a session named last, kept by its digest; a session not known keeps none. */
function noteNextNamed(
  nextNamed: Map<string, WorkNextNamed>,
  payload: Extract<WorkLedgerEvent, { type: "plan.work.next" }>["payload"],
): void {
  if (payload.providerSessionDigest !== null && payload.occurredAt !== undefined)
    nextNamed.set(payload.providerSessionDigest, { next: payload.next, at: payload.occurredAt });
}

/**
 * Applies events in order. A change that is not exactly the next revision of its record was made
 * from an old copy and never applies, and nothing changes a record that has ended.
 */
export function foldWorkLedger(
  events: Iterable<WorkLedgerEvent>,
  base: WorkLedger = EMPTY_WORK_LEDGER,
): WorkLedger {
  const records = new Map(base.records);
  const called = new Map(base.called);
  const sessions = new Map(base.sessions);
  const undelivered = new Map(base.undelivered);
  const causedBy = new Map(base.causedBy);
  const answered = new Map(base.answered);
  const problemsGiven = new Map(base.problemsGiven);
  const forOwner = new Set(base.forOwner);
  const deliveredFrom = new Map(base.deliveredFrom);
  const causes = new Map(base.causes);
  const changedAt = new Map(base.changedAt);
  const resultsGiven = new Map(base.resultsGiven);
  const resultOfVerdict = new Map(base.resultOfVerdict);
  const holds = new Map(base.holds);
  const messages = new Map(base.messages);
  const unbacked = new Map(base.unbacked);
  const reached = new Map(base.reached);
  const waits = new Map(base.waits);
  const questions = new Set(base.questions);
  const nextNamed = new Map(base.nextNamed);
  const shown = new Map(base.shown);
  const pushed = new Map(base.pushed);
  const changedOrder = new Map(base.changedOrder);
  let changes = base.changes;
  for (const event of events) {
    // What a turn's names went with; a surface reads it, and no record changes.
    if (event.type === "plan.work.backed") continue;
    if (event.type === "plan.work.next") {
      noteNextNamed(nextNamed, event.payload);
      continue;
    }
    if (event.type === "plan.work.shown") {
      const { itemId, revision, agentId, workspaceId, wait } = event.payload;
      shown.set(itemId, { revision, agentId, workspaceId, wait });
      continue;
    }
    if (event.type === "plan.work.pushed") {
      foldPushed(pushed, event.payload);
      continue;
    }
    if (event.type === "plan.work.unbacked") {
      const { agentId, workspaceId, named } = event.payload;
      const key = partyKey({ kind: "agent", agentId, workspaceId });
      if (named.length === 0) unbacked.delete(key);
      else unbacked.set(key, named);
      // It ends the sender's turn: what that turn reached backs no later one.
      reached.delete(key);
      continue;
    }
    if (event.type === "plan.work.waiting") {
      foldWait(waits, event.payload);
      continue;
    }
    if (event.type === "plan.work.held") {
      foldHeld(holds, event.payload);
      continue;
    }
    if (event.type === "plan.work.called") {
      foldCalled({ called, sessions, undelivered, waits, deliveredFrom }, event.payload);
      continue;
    }
    if (event.type === "plan.work.undelivered") {
      foldUndelivered({ called, undelivered }, event.payload);
      continue;
    }
    const { record } = event.payload;
    const current = records.get(record.itemId);
    if (!PLAN_ITEM_ID.test(record.itemId) || record.revision !== (current?.revision ?? 0) + 1)
      continue;
    // A closed record stays as it ended, but for a reviewer's approval after its own problem.
    if (
      current !== undefined &&
      current.state !== "open" &&
      !liftsOwnProblem(current, record, event.payload.by)
    )
      continue;
    records.set(record.itemId, record);
    if (current === undefined && event.payload.cause === "asked") questions.add(record.itemId);
    changes += 1;
    changedOrder.set(record.itemId, changes);
    const wait = waits.get(record.itemId);
    if (wait?.ended === null && !withWorker(record, wait.agent))
      waits.set(record.itemId, { ...wait, ended: "left", endedAt: null });
    causedBy.set(record.itemId, event.payload.by);
    if (ANSWER_CAUSES.has(event.payload.cause))
      answered.set(answeredKey(record.itemId, event.payload.by), record.revision);
    if (givesProblem(current, record, event.payload.cause)) {
      const given = problemsGiven.get(record.itemId) ?? [];
      const problem = { revision: record.revision, by: event.payload.by };
      problemsGiven.set(record.itemId, [...given, problem].slice(-PROBLEMS_REMEMBERED));
    }
    if (changedForOwner(current, record, event.payload.by)) forOwner.add(record.itemId);
    else forOwner.delete(record.itemId);
    causes.set(record.itemId, event.payload.cause);
    const at = event.payload.occurredAt ?? record.createdAt;
    changedAt.set(record.itemId, at);
    const agentId = calledAgent(record, event.payload.by);
    if (agentId !== null) {
      const key = partyKey(event.payload.by);
      const others = (reached.get(key) ?? []).filter(
        (reach) => reach.agentId !== agentId || reach.itemId !== record.itemId,
      );
      reached.set(key, [...others, { agentId, itemId: record.itemId, at }].slice(-MAXIMUM_REACHED));
    }
    if (record.result !== null && (current?.result ?? null) === null)
      resultsGiven.set(record.itemId, (resultsGiven.get(record.itemId) ?? 0) + 1);
    if (record.reviews !== null && record.verdicts.length > (current?.verdicts.length ?? 0)) {
      const seen = resultOfVerdict.get(record.itemId) ?? [];
      const given = resultsGiven.get(record.reviews) ?? 0;
      // The result present when it was said, or else the next one.
      const about = records.get(record.reviews)?.result ? given : given + 1;
      const added = record.verdicts.slice(seen.length).map(() => about);
      resultOfVerdict.set(record.itemId, [...seen, ...added]);
    }
    const { message } = event.payload;
    if (message === undefined) continue;
    messages.set(message.id, { itemId: record.itemId, revision: record.revision });
  }
  return {
    records,
    called,
    sessions,
    undelivered,
    causedBy,
    answered,
    problemsGiven,
    forOwner,
    deliveredFrom,
    causes,
    changedAt,
    resultsGiven,
    resultOfVerdict,
    holds,
    messages,
    unbacked,
    reached,
    waits,
    questions,
    nextNamed,
    shown,
    pushed,
    changes,
    changedOrder,
  };
}

/** An agent's hold is set, or lifted by a null reason. */
function foldHeld(
  holds: Map<string, WorkHold>,
  payload: Extract<WorkLedgerEvent, { type: "plan.work.held" }>["payload"],
): void {
  const { agentId, workspaceId, reason, until, unordered, provider } = payload;
  const key = partyKey({ kind: "agent", agentId, workspaceId });
  if (reason === null) {
    holds.delete(key);
    return;
  }
  const order = unordered === true ? { unordered } : {};
  const account = provider === undefined ? {} : { provider };
  holds.set(key, { agentId, workspaceId, reason, until, ...order, ...account });
}

/** A call that was written and never got: given again, unless a later call was given since. */
function foldUndelivered(
  ledger: { [Key in "called" | "undelivered"]: Mutable<WorkLedger[Key]> },
  payload: Extract<WorkLedgerEvent, { type: "plan.work.undelivered" }>["payload"],
): void {
  const { called, undelivered } = ledger;
  const { itemId, revision, code } = payload;
  const before = undelivered.get(itemId);
  // What is said late of an earlier call says nothing of a later one.
  if (revision < Math.max(before?.revision ?? 0, called.get(itemId) ?? 0)) return;
  const again = before?.revision === revision;
  undelivered.set(itemId, { revision, code, final: again || FINAL_CODES.has(code) });
  // Recorded as given when it was written, and then never got.
  if (called.get(itemId) === revision) called.set(itemId, revision - 1);
}

/** The commits, each once at its last place, newest last, at most {@link MAXIMUM_CLEARED_HEADS}. */
function rememberedCommits(commits: readonly string[]): string[] {
  const once = commits.filter((one, index, all) => all.indexOf(one, index + 1) === -1);
  return once.slice(-MAXIMUM_CLEARED_HEADS);
}

/**
 * A push adds its head once, newest last, and remembers the commit of a head the bound drops; a
 * landing clears the heads and those dropped, names the one it saw, and remembers the commits of all
 * it cleared, each once.
 */
function foldPushed(
  pushed: Map<string, WorkPushed>,
  payload: Extract<WorkLedgerEvent, { type: "plan.work.pushed" }>["payload"],
): void {
  const { itemId, commit, ref, landedRevision } = payload;
  const before = pushed.get(itemId);
  const cleared = before?.cleared ?? [];
  const dropped = before?.dropped ?? [];
  if (landedRevision !== null) {
    const landing = [...dropped, ...(before?.heads ?? []).map((head) => head.commit), commit];
    pushed.set(itemId, {
      heads: [],
      dropped: [],
      landed: { commit, ref, revision: landedRevision },
      cleared: rememberedCommits([...cleared, ...landing]),
    });
    return;
  }
  const others = (before?.heads ?? []).filter((head) => head.commit !== commit || head.ref !== ref);
  const heads = [...others, { commit, ref }];
  const kept = heads.slice(-MAXIMUM_PUSHED_HEADS);
  // A head pushed again is kept, not dropped; one the bound drops still lands with the rest.
  const gone = heads.slice(0, -MAXIMUM_PUSHED_HEADS).map((head) => head.commit);
  pushed.set(itemId, {
    heads: kept,
    dropped: rememberedCommits([...dropped.filter((one) => one !== commit), ...gone]),
    landed: before?.landed ?? null,
    cleared,
  });
}

/**
 * ADR-0765: whether a change was made for the owner. An agent that is neither the record's worker
 * nor its requester changed it while the owner held it, and did not keep it: such an agent can have
 * done so only for the owner, as an agent above the record or as the owner's delegate. The agent is
 * compared, not its session: a worker that gives its result from another conversation, as
 * pli_77e9d35f allows, still acts on its own work.
 */
export function changedForOwner(
  before: WorkRecord | undefined,
  after: WorkRecord,
  by: WorkParty,
): boolean {
  if (before?.with.kind !== "owner" || by.kind !== "agent") return false;
  if (sameAgent(before.worker, by) || sameAgent(before.requester, by)) return false;
  return !(after.state === "open" && sameAgent(after.with, by));
}

/** The open record is its worker's move, with no result: a wait of that worker can hold on it. */
export function withWorker(record: WorkRecord, agent: WorkAgent): boolean {
  return (
    record.state === "open" &&
    record.result === null &&
    sameParty(record.with, agent) &&
    sameParty(record.worker, agent)
  );
}

type Mutable<T> = T extends ReadonlyMap<infer K, infer V> ? Map<K, V> : never;

/**
 * A call reached its session: the revision it gave, the session that took it, the wait and the
 * missed delivery it ends, and the agent whose words it carried (pli_79b5ffe8).
 */
function foldCalled(
  ledger: {
    [Key in "called" | "sessions" | "undelivered" | "waits" | "deliveredFrom"]: Mutable<
      WorkLedger[Key]
    >;
  },
  payload: Extract<WorkLedgerEvent, { type: "plan.work.called" }>["payload"],
): void {
  const { called, sessions, undelivered, waits, deliveredFrom } = ledger;
  const { itemId, revision, providerSessionDigest, fromAgentId, textDigest } = payload;
  if (revision > (called.get(itemId) ?? 0)) called.set(itemId, revision);
  if (fromAgentId !== undefined && textDigest !== undefined)
    deliveredFrom.set(textDigest, fromAgentId);
  // A later call starts a turn of its own for the record: the wait was for the one before. A
  // handed wait is for what the agent named, so it outlives that turn (ADR-0730).
  const wait = waits.get(itemId);
  if (wait?.ended === null && wait.on === null && revision > wait.revision)
    waits.set(itemId, { ...wait, ended: "called", endedAt: null });
  if (providerSessionDigest) {
    sessions.delete(providerSessionDigest);
    sessions.set(providerSessionDigest, { itemId, revision });
  }
  const missed = undelivered.get(itemId);
  // A call that was returned and offered again is given now; returned once more, it stays so.
  if (missed !== undefined && missed.revision < revision) undelivered.delete(itemId);
  else if (missed?.final === true && missed.revision === revision) undelivered.delete(itemId);
}

/**
 * The agent a change by `by` calls: the one whose move the open record is now, when the change
 * called it or the record holds a result for it. Null when it calls nobody but `by`.
 */
function calledAgent(record: WorkRecord, by: WorkParty): string | null {
  const { state, with: to } = record;
  if (state !== "open" || to.kind !== "agent" || by.kind !== "agent") return null;
  if (to.agentId === by.agentId) return null;
  return record.callRevision === record.revision || record.result !== null ? to.agentId : null;
}
