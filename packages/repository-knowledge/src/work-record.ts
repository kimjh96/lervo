import {
  foldPlanItem,
  PLAN_ITEM_ID,
  PLAN_LEDGER_MODULE,
  type PlanItem,
  type PlanLedgerEvent,
} from "./plan-ledger.js";
import { liftsOwnProblem, WORK_RECORD_CLOSED_REVIEW_MODULE } from "./work-record-closed-review.js";
import {
  CHANGED_AT_SHAPE,
  CHANGED_ORDER_SHAPE,
  plainShape,
  MESSAGE_SHAPE,
  PLAN_ITEM_SHAPE,
  RECORD_SHAPE,
  WAIT_SHAPE,
  WORK_LEDGER_KEPT_MODULE,
} from "./work-ledger-kept.js";
import {
  derivedMap,
  derivedSet,
  LayeredMap,
  LayeredSet,
  WORK_LEDGER_LAYERS_MODULE,
  type IndexedMap,
} from "./work-ledger-layers.js";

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
  /**
   * ADR-0882: the owner's message this work comes from, by the item ID its message took. The
   * owner's record names its latest message, and work an agent gives names the one the agent named
   * (ADR-0993). Absent where that is unknown, as on every record made before.
   */
  readonly origin?: string;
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
  /**
   * Rule 2 sent the record up at an end of its worker, already called to it again, whose commits
   * nobody could read; earlier ends may have been read.
   */
  | "unread"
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

/**
 * What a handed wait waits for: a program Lervo runs apart from the session, a time, or a commit
 * the default branch holds (ADR-0737).
 */
export type HandedWaitKind = "run" | "time" | "landed";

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
  /** Whether its worker, after that end, made the record wait for another (`waits_for`). */
  readonly answered: boolean;
  /** How many of the core's own waits the record has had; a handed wait does not count. */
  readonly count: number;
  /** What a wait the agent handed Lervo waits for; null for the core's own wait (ADR-0730). */
  readonly on: HandedWaitKind | null;
  /** The commit a `landed` wait waits for the default branch to hold; null for any other wait. */
  readonly commit: string | null;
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
        /** With the start of a `landed` wait only: the commit it waits for. */
        readonly commit?: string;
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
        /**
         * When a running turn of the called agent was told the call at a tool call, instead of a
         * turn of its own (ADR-0700). Such a call names no session: the turn was for another record.
         */
        readonly toldAt?: string;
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

/**
 * Every map is read by key from the rows of a kept fold, under the changes folded since (ADR-0826):
 * iterating one reads all its rows, so a list reads a kept index instead (work-record-links.ts).
 */
export interface WorkLedger {
  readonly records: IndexedMap<WorkRecord>;
  /** The latest revision of each record that reached its session. */
  readonly called: ReadonlyMap<string, number>;
  /**
   * By record: the place, in the store's order, of the change its last call gave. What ended after
   * it, no call has told. A call given after the record changed again leaves the place before it,
   * so something may be told twice, never missed.
   */
  readonly calledPlace: ReadonlyMap<string, WorkCalledPlace>;
  /**
   * The last call each session took, by the digest of its provider session: what its turn is for.
   * The session that took one last is the last.
   */
  readonly sessions: ReadonlyMap<string, { readonly itemId: string; readonly revision: number }>;
  readonly undelivered: ReadonlyMap<string, WorkUndelivered>;
  /** Who made each record's last change. */
  readonly causedBy: ReadonlyMap<string, WorkParty>;
  /** By record: the revision of its last change that its worker did not make. */
  readonly notByWorker: ReadonlyMap<string, number>;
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
   * Who made each record, and so whose words its title and done-when are (ADR-0877): an agent, the
   * owner, or Lervo in an agent's name. Kept from the change that made it, since a hand-over or a
   * party that is gone moves the requester. Agent and workspace IDs only.
   */
  readonly writtenBy: ReadonlyMap<string, WorkParty>;
  /**
   * By the digest of a delivered turn's text: the agent whose words it carried, as the core named
   * it when it made the turn (pli_79b5ffe8). Never read from the text itself.
   */
  readonly deliveredFrom: ReadonlyMap<string, string>;
  /**
   * By record: the agents whose work on it was handed to another agent, each once with its newest
   * such hand-over, oldest first (pli_5e788ca3). The record names only its present worker, so
   * without this nobody could tell a running turn that its work went on to somebody else.
   */
  readonly handedFrom: ReadonlyMap<string, readonly WorkHandedFrom[]>;
  /** What each record's last change was, such as `answered` or `problem` (ADR-0726). */
  readonly causes: ReadonlyMap<string, WorkCause>;
  /**
   * By record: the revision of its last change other than Lervo moving it from a party that is
   * gone. What was said with that change is still the last thing said on the record.
   */
  readonly actedRevision: ReadonlyMap<string, number>;
  /** By record: the revision of its last ask, whose words an open question is read by. */
  readonly askedRevision: ReadonlyMap<string, number>;
  /**
   * By record: the revision of its last call of any cause but `ready`. Such a call brings more than
   * an end below the record, so taking a result never withdraws it (ADR-1127).
   */
  readonly otherCallRevision: ReadonlyMap<string, number>;
  /** When each record last changed; `changedSince` reads the records changed after a time. */
  readonly changedAt: IndexedMap<string>;
  /** How many results each record was given: changes from no result to one, in order. */
  readonly resultsGiven: ReadonlyMap<string, number>;
  /**
   * By review: for each of its verdicts, the number of the reviewed record's result it speaks of,
   * counted as `resultsGiven` counts: the result present when it was said, or else the next one.
   * Order, never a clock, says which result a verdict is about.
   */
  readonly resultOfVerdict: ReadonlyMap<string, readonly number[]>;
  /**
   * By commit: each verdict that named it, on any record, in the store's order (ADR-1026), so a
   * reader finds what a reviewer said of a commit without reading every record ever made.
   */
  readonly verdictsNaming: ReadonlyMap<string, readonly WorkVerdictPlace[]>;
  readonly holds: ReadonlyMap<string, WorkHold>;
  /** The change each of the owner's messages made, so one is recorded once. */
  readonly messages: IndexedMap<WorkMessage>;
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
  readonly waits: IndexedMap<WorkWait>;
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
  /**
   * By record: the place of its last change in that order, so readers never compare clocks;
   * `changedAfter` reads the records changed after a place.
   */
  readonly changedOrder: IndexedMap<number>;
  /**
   * The plan items as the `plan.item.*` events left them, parents unchecked (ADR-0563). They are
   * folded and kept with the records, so a process that has read nothing folds only the plan
   * events written since the kept head; `planLedgerOf` reads them as the plan ledger.
   */
  readonly planItems: IndexedMap<PlanItem>;
}

/**
 * What a party was to a record before a change took it: its worker, the one its result is for, or
 * the one a question of its worker was with.
 */
export type WorkRole = "worker" | "requester" | "asked";

/** A change that took a record from a party: whose it was, as what, and when and by whom it went. */
export interface WorkHandedFrom {
  readonly party: WorkAgent;
  readonly role: WorkRole;
  readonly by: WorkParty;
  /** `by` handed it over for the owner (ADR-0765). */
  readonly forOwner: boolean;
  /** The revision it gave the record. */
  readonly revision: number;
  /** Its place in the store's order, and its time, as `changedOrder` and `changedAt` give them. */
  readonly order: number;
  readonly at: string;
}

/** The change one of the owner's messages made: its record, and the revision it gave it. */
export interface WorkMessage {
  readonly itemId: string;
  readonly revision: number;
}

/** Where a verdict stands: its record, and its place among that record's verdicts. */
export interface WorkVerdictPlace {
  readonly itemId: string;
  readonly index: number;
}

/** The place of the change a record's last call gave, and the place before that call. */
export interface WorkCalledPlace {
  readonly place: number;
  readonly before: number;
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

/**
 * The module files whose code decides what a work ledger fold holds: this one and the rules it
 * applies. A fold kept beside a store is reused only by code with the same rules: a bundle is known
 * by a digest of what these files hold (`work-ledger-fold-rules.mjs`), and code that runs from its
 * own files is known by those files.
 */
export const WORK_LEDGER_FOLD_MODULES: readonly string[] = [
  import.meta.url,
  WORK_RECORD_CLOSED_REVIEW_MODULE,
  PLAN_LEDGER_MODULE,
  WORK_LEDGER_KEPT_MODULE,
  WORK_LEDGER_LAYERS_MODULE,
];

export const EMPTY_WORK_LEDGER: WorkLedger = Object.freeze({
  records: LayeredMap.empty(RECORD_SHAPE),
  called: LayeredMap.empty(plainShape<number>()),
  calledPlace: LayeredMap.empty(plainShape<WorkCalledPlace>()),
  sessions: LayeredMap.empty(plainShape<{ itemId: string; revision: number }>()),
  undelivered: LayeredMap.empty(plainShape<WorkUndelivered>()),
  causedBy: LayeredMap.empty(plainShape<WorkParty>()),
  notByWorker: LayeredMap.empty(plainShape<number>()),
  answered: LayeredMap.empty(plainShape<number>()),
  problemsGiven: LayeredMap.empty(plainShape<readonly WorkProblemGiven[]>()),
  forOwner: LayeredSet.empty(),
  writtenBy: LayeredMap.empty(plainShape<WorkParty>()),
  deliveredFrom: LayeredMap.empty(plainShape<string>()),
  handedFrom: LayeredMap.empty(plainShape<readonly WorkHandedFrom[]>()),
  causes: LayeredMap.empty(plainShape<WorkCause>()),
  actedRevision: LayeredMap.empty(plainShape<number>()),
  askedRevision: LayeredMap.empty(plainShape<number>()),
  otherCallRevision: LayeredMap.empty(plainShape<number>()),
  changedAt: LayeredMap.empty(CHANGED_AT_SHAPE),
  resultsGiven: LayeredMap.empty(plainShape<number>()),
  resultOfVerdict: LayeredMap.empty(plainShape<readonly number[]>()),
  verdictsNaming: LayeredMap.empty(plainShape<readonly WorkVerdictPlace[]>()),
  holds: LayeredMap.empty(plainShape<WorkHold>()),
  messages: LayeredMap.empty(MESSAGE_SHAPE),
  unbacked: LayeredMap.empty(plainShape<readonly string[]>()),
  reached: LayeredMap.empty(plainShape<readonly WorkReach[]>()),
  waits: LayeredMap.empty(WAIT_SHAPE),
  questions: LayeredSet.empty(),
  nextNamed: LayeredMap.empty(plainShape<WorkNextNamed>()),
  shown: LayeredMap.empty(plainShape<WorkShown>()),
  pushed: LayeredMap.empty(plainShape<WorkPushed>()),
  changes: 0,
  changedOrder: LayeredMap.empty(CHANGED_ORDER_SHAPE),
  planItems: LayeredMap.empty(PLAN_ITEM_SHAPE),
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

/**
 * A wait began, or ended for its reason; an end that is not of the wait it names changes nothing.
 * True when it ended the wait.
 */
function foldWait(
  waits: LayeredMap<WorkWait>,
  payload: Extract<WorkLedgerEvent, { type: "plan.work.waiting" }>["payload"],
): boolean {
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
      answered: false,
      count,
      on,
      commit: payload.commit ?? null,
      exit: null,
    });
    return false;
  }
  if (before?.since !== since || before.on !== on || isWaitEnd(before.ended)) return false;
  // A written end replaces one the fold inferred from its own change, as a climb that ran out.
  const { exitCode, signal } = payload;
  const exit = exitCode === undefined || signal === undefined ? null : { exitCode, signal };
  waits.set(itemId, { ...before, ended, endedAt: payload.revision, exit });
  return true;
}

/** The steps a session named last, kept by its digest; a session not known keeps none. */
function noteNextNamed(
  nextNamed: LayeredMap<WorkNextNamed>,
  payload: Extract<WorkLedgerEvent, { type: "plan.work.next" }>["payload"],
): void {
  if (payload.providerSessionDigest !== null && payload.occurredAt !== undefined)
    nextNamed.set(payload.providerSessionDigest, { next: payload.next, at: payload.occurredAt });
}

/**
 * Applies events in order; `foldRecordChange` decides which record changes apply. A plan event
 * changes only the plan items and counts as no change of a record.
 */
export function foldWorkLedger(
  events: Iterable<WorkLedgerEvent | PlanLedgerEvent>,
  base: WorkLedger = EMPTY_WORK_LEDGER,
): WorkLedger {
  // Each copy holds the changes since the kept head, not the rows (ADR-0826).
  const records = derivedMap(base.records, RECORD_SHAPE);
  const called = derivedMap(base.called, plainShape());
  const calledPlace = derivedMap(base.calledPlace, plainShape());
  const sessions = derivedMap(base.sessions, plainShape());
  const undelivered = derivedMap(base.undelivered, plainShape());
  const causedBy = derivedMap(base.causedBy, plainShape());
  const notByWorker = derivedMap(base.notByWorker, plainShape());
  const answered = derivedMap(base.answered, plainShape());
  const problemsGiven = derivedMap(base.problemsGiven, plainShape());
  const forOwner = derivedSet(base.forOwner);
  const writtenBy = derivedMap(base.writtenBy, plainShape());
  const deliveredFrom = derivedMap(base.deliveredFrom, plainShape());
  const handedFrom = derivedMap(base.handedFrom, plainShape());
  const causes = derivedMap(base.causes, plainShape());
  const actedRevision = derivedMap(base.actedRevision, plainShape());
  const askedRevision = derivedMap(base.askedRevision, plainShape());
  const otherCallRevision = derivedMap(base.otherCallRevision, plainShape());
  const changedAt = derivedMap(base.changedAt, CHANGED_AT_SHAPE);
  const resultsGiven = derivedMap(base.resultsGiven, plainShape());
  const resultOfVerdict = derivedMap(base.resultOfVerdict, plainShape());
  const verdictsNaming = derivedMap(base.verdictsNaming, plainShape());
  const holds = derivedMap(base.holds, plainShape());
  const messages = derivedMap(base.messages, MESSAGE_SHAPE);
  const unbacked = derivedMap(base.unbacked, plainShape());
  const reached = derivedMap(base.reached, plainShape());
  const waits = derivedMap(base.waits, WAIT_SHAPE);
  const questions = derivedSet(base.questions);
  const nextNamed = derivedMap(base.nextNamed, plainShape());
  const shown = derivedMap(base.shown, plainShape());
  const pushed = derivedMap(base.pushed, plainShape());
  const changedOrder = derivedMap(base.changedOrder, CHANGED_ORDER_SHAPE);
  const planItems = derivedMap(base.planItems, PLAN_ITEM_SHAPE);
  let changes = base.changes;
  for (const event of events) {
    if (
      event.type === "plan.item.captured" ||
      event.type === "plan.item.updated" ||
      event.type === "plan.item.closed"
    ) {
      foldPlanItem(planItems, event);
      continue;
    }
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
      const { itemId, revision } = event.payload;
      // The change a wait's end made is not its worker's turn, though the change names the worker.
      const endChanged = revision !== null && records.get(itemId)?.revision === revision;
      if (foldWait(waits, event.payload) && endChanged) notByWorker.set(itemId, revision);
      continue;
    }
    if (event.type === "plan.work.held") {
      foldHeld(holds, event.payload);
      continue;
    }
    if (event.type === "plan.work.called") {
      foldCalledPlace({ records, changedOrder, called, calledPlace }, event.payload);
      foldCalled({ called, sessions, undelivered, waits, deliveredFrom }, event.payload);
      continue;
    }
    if (event.type === "plan.work.undelivered") {
      foldUndelivered({ called, calledPlace, undelivered }, event.payload);
      continue;
    }
    const fold = { records, questions, changedOrder, waits, causedBy, notByWorker, forOwner };
    const said = { writtenBy, causes, actedRevision, askedRevision, changedAt, reached, messages };
    const standing = { answered, problemsGiven, handedFrom, otherCallRevision };
    const judged = { resultsGiven, resultOfVerdict, verdictsNaming };
    const writes = { ...fold, ...said, ...standing, ...judged };
    if (foldRecordChange(writes, event.payload, changes + 1)) changes += 1;
  }
  return {
    records,
    called,
    calledPlace,
    sessions,
    undelivered,
    causedBy,
    notByWorker,
    answered,
    problemsGiven,
    forOwner,
    writtenBy,
    deliveredFrom,
    handedFrom,
    causes,
    actedRevision,
    askedRevision,
    otherCallRevision,
    changedAt,
    resultsGiven,
    resultOfVerdict,
    verdictsNaming,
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
    planItems,
  };
}

/** The maps one record change writes, as `foldWorkLedger` derives them. */
type RecordChangeFold = {
  [
    Key in
      | "records"
      | "changedOrder"
      | "waits"
      | "causedBy"
      | "writtenBy"
      | "notByWorker"
      | "causes"
      | "actedRevision"
      | "askedRevision"
      | "otherCallRevision"
      | "changedAt"
      | "reached"
      | "resultsGiven"
      | "resultOfVerdict"
      | "verdictsNaming"
      | "messages"
      | "answered"
      | "problemsGiven"
      | "handedFrom"
  ]: Mutable<WorkLedger[Key]>;
} & { readonly [Key in "questions" | "forOwner"]: LayeredSet };

/**
 * Applies one record change, at place `order` in the store's order, and says whether it applied. A
 * change that is not exactly the next revision of its record was made from an old copy and never
 * applies, and nothing changes a record that has ended.
 */
function foldRecordChange(ledger: RecordChangeFold, change: WorkChange, order: number): boolean {
  const { record } = change;
  const { records, questions, changedOrder, waits, causedBy, notByWorker, forOwner } = ledger;
  const { causes, changedAt, reached, resultsGiven, resultOfVerdict, messages } = ledger;
  const current = records.get(record.itemId);
  if (!PLAN_ITEM_ID.test(record.itemId) || record.revision !== (current?.revision ?? 0) + 1)
    return false;
  // A closed record stays as it ended, but for a reviewer's approval after its own problem.
  if (
    current !== undefined &&
    current.state !== "open" &&
    !liftsOwnProblem(current, record, change.by)
  )
    return false;
  records.set(record.itemId, record);
  if (current === undefined && change.cause === "asked") questions.add(record.itemId);
  if (current === undefined) ledger.writtenBy.set(record.itemId, change.by);
  changedOrder.set(record.itemId, order);
  const wait = waits.get(record.itemId);
  if (wait?.ended === null && !withWorker(record, wait.agent))
    waits.set(record.itemId, { ...wait, ended: "left", endedAt: null });
  else if (
    wait !== undefined &&
    wait.endedAt !== null &&
    change.cause === "waits_for" &&
    sameParty(change.by, wait.agent)
  )
    waits.set(record.itemId, { ...wait, answered: true });
  causedBy.set(record.itemId, change.by);
  if (!sameParty(change.by, record.worker)) notByWorker.set(record.itemId, record.revision);
  if (changedForOwner(current, record, change.by)) forOwner.add(record.itemId);
  else forOwner.delete(record.itemId);
  causes.set(record.itemId, change.cause);
  if (change.cause !== "gone") ledger.actedRevision.set(record.itemId, record.revision);
  if (ANSWER_CAUSES.has(change.cause))
    ledger.answered.set(answeredKey(record.itemId, change.by), record.revision);
  if (givesProblem(current, record, change.cause)) {
    const given = ledger.problemsGiven.get(record.itemId) ?? [];
    const problem = { revision: record.revision, by: change.by };
    ledger.problemsGiven.set(record.itemId, [...given, problem].slice(-PROBLEMS_REMEMBERED));
  }
  if (change.cause === "asked") ledger.askedRevision.set(record.itemId, record.revision);
  if (change.cause !== "ready" && record.callRevision === record.revision)
    ledger.otherCallRevision.set(record.itemId, record.revision);
  const at = change.occurredAt ?? record.createdAt;
  changedAt.set(record.itemId, at);
  if (current !== undefined)
    noteHandedFrom(ledger.handedFrom, current, record, {
      by: change.by,
      forOwner: forOwner.has(record.itemId),
      revision: record.revision,
      order,
      at,
    });
  const agentId = calledAgent(record, change.by);
  if (agentId !== null) {
    const key = partyKey(change.by);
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
  noteVerdicts(ledger.verdictsNaming, record, current?.verdicts.length ?? 0);
  const { message } = change;
  if (message !== undefined)
    messages.set(message.id, { itemId: record.itemId, revision: record.revision });
  return true;
}

/**
 * Notes each party a change took the record from, by conversation: its worker when the work went on,
 * and its requester or the one it was with when nothing of the record is that party's any more.
 */
function noteHandedFrom(
  handedFrom: Mutable<WorkLedger["handedFrom"]>,
  before: WorkRecord,
  record: WorkRecord,
  handed: Omit<WorkHandedFrom, "party" | "role">,
): void {
  const had: readonly (readonly [WorkRole, WorkParty])[] = [
    ["worker", before.worker],
    ["requester", before.requester],
    ["asked", before.with],
  ];
  const took: WorkHandedFrom[] = [];
  for (const [role, party] of had) {
    if (party.kind !== "agent" || took.some((other) => sameParty(other.party, party))) continue;
    const keeps = role === "worker" ? sameParty(record.worker, party) : hasPart(record, party);
    if (!keeps) took.push({ party, role, ...handed });
  }
  if (took.length === 0) return;
  const others = (handedFrom.get(record.itemId) ?? []).filter(
    (earlier) =>
      !took.some(({ party, role }) => role === earlier.role && sameParty(party, earlier.party)),
  );
  handedFrom.set(record.itemId, [...others, ...took]);
}

/** Whether the record is still the party's: to work on, to take the result of, or to answer. */
export function hasPart(record: WorkRecord, party: WorkParty): boolean {
  return [record.worker, record.requester, record.with].some((held) => sameParty(held, party));
}

/** Notes each verdict the record was given since its first `known` ones, by the commit it named. */
function noteVerdicts(
  verdictsNaming: Mutable<WorkLedger["verdictsNaming"]>,
  { itemId, verdicts }: WorkRecord,
  known: number,
): void {
  for (const [index, { commit }] of verdicts.entries())
    if (index >= known && commit !== null)
      verdictsNaming.set(commit, [...(verdictsNaming.get(commit) ?? []), { itemId, index }]);
}

/** An agent's hold is set, or lifted by a null reason. */
function foldHeld(
  holds: LayeredMap<WorkHold>,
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
  ledger: { [Key in "called" | "calledPlace" | "undelivered"]: Mutable<WorkLedger[Key]> },
  payload: Extract<WorkLedgerEvent, { type: "plan.work.undelivered" }>["payload"],
): void {
  const { called, calledPlace, undelivered } = ledger;
  const { itemId, revision, code } = payload;
  const before = undelivered.get(itemId);
  // What is said late of an earlier call says nothing of a later one.
  if (revision < Math.max(before?.revision ?? 0, called.get(itemId) ?? 0)) return;
  const again = before?.revision === revision;
  undelivered.set(itemId, { revision, code, final: again || FINAL_CODES.has(code) });
  // Recorded as given when it was written, and then never got.
  if (called.get(itemId) !== revision) return;
  called.set(itemId, revision - 1);
  const given = calledPlace.get(itemId);
  if (given !== undefined) calledPlace.set(itemId, { place: given.before, before: given.before });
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
  pushed: LayeredMap<WorkPushed>,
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

type Mutable<T> = T extends ReadonlyMap<string, infer V> ? LayeredMap<V> : never;

/**
 * Where the change a call gave stands in the store's order; read before `called` takes the call.
 * Only the place of the last change is known, so a call for an earlier one keeps the place it had.
 */
function foldCalledPlace(
  ledger: Pick<WorkLedger, "records" | "changedOrder" | "called"> & {
    readonly calledPlace: Mutable<WorkLedger["calledPlace"]>;
  },
  { itemId, revision }: Extract<WorkLedgerEvent, { type: "plan.work.called" }>["payload"],
): void {
  const { records, changedOrder, called, calledPlace } = ledger;
  if (revision <= (called.get(itemId) ?? 0)) return;
  const before = calledPlace.get(itemId)?.place ?? 0;
  const last = records.get(itemId)?.revision === revision ? changedOrder.get(itemId) : undefined;
  calledPlace.set(itemId, { place: last ?? before, before });
}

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
export function calledAgent(record: WorkRecord, by: WorkParty): string | null {
  const { state, with: to } = record;
  if (state !== "open" || to.kind !== "agent" || by.kind !== "agent") return null;
  if (to.agentId === by.agentId) return null;
  return record.callRevision === record.revision || record.result !== null ? to.agentId : null;
}
