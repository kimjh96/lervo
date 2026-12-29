// What the work link is given (ADR-0700): the work room, and what it shows and keeps.
import type { TurnReport, WatchedSessions } from "./core-link-turn-push.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import type { WorkArrival, WorkArrivals } from "./work-arrivals.js";
import type { MessageShown } from "./work-messages.js";
import type { PartedLook } from "./work-room-look.js";
import type { LookCause } from "./work-room-resting.js";
import type { TurnPauses } from "./work-turn-pauses.js";
import type { DeliverySender, EndedWorkTurn, MessageRead, OwnerMessage } from "./work-room.js";

/** What the link asks of the work room. */
export interface WorkLinkRoom {
  ownerWrote(
    context: RoomContext,
    sessionId: string,
    busy: boolean,
    message?: OwnerMessage,
  ): Promise<void>;
  /** No agent is known to have got the message: its record is not called by itself. */
  messageNotGiven(context: RoomContext, messageId: string, read: MessageRead): Promise<void>;
  /** Its agent never got the message, and the app gave its words back. */
  messageReturned(context: RoomContext, sessionId: string, messageId: string): Promise<void>;
  began(context: RoomContext, sessionId: string, deliveryId: string): Promise<void>;
  /** Judges a turn's end; the next look finds what is due after it. */
  ended(context: RoomContext, sessionId: string, ended: EndedWorkTurn): Promise<void>;
  backgroundEnded(context: RoomContext, sessionId: string): Promise<void>;
  /** `ordered`: what came before the stop is marked on disk as before it. */
  stopped(context: RoomContext, ordered: boolean): Promise<void>;
  /** The app says which sessions run; the next look settles the turns no session runs any more. */
  cutOff(sessions: WatchedSessions): Promise<void>;
  /** How calls went, in the order they came: of each, whether a record has it, or why it failed. */
  reported(reports: readonly TurnReport[]): Promise<readonly PromiseSettledResult<boolean>[]>;
  /** Every call due now, found in one step: for what rides an answer, before an app asks. */
  due(): Promise<readonly RoomDelivery[]>;
  /** A look at the records in parts, each run when it is asked for; `cause`: why it was asked for. */
  look(cause: LookCause): PartedLook;
  /** Of an agent's sessions in a conversation, the one whose turn was recorded last. */
  lastWorked(
    workspaceId: string,
    agentId: string,
    sessions: readonly string[],
  ): Promise<string | null>;
  /** The sender of a turn this process made, as its envelope names it; null for Lervo's own. */
  senderOf(deliveryId: string): DeliverySender | null;
  /** The agents delivered turns read back from a transcript came from, as their calls' records say. */
  sentBy(texts: readonly (string | null)[]): Promise<(string | null)[]>;
}

export interface WorkLinkPorts {
  now(): number;
  /** Runs once after a delay; answers how to call it off. */
  schedule(run: () => void, delayMs: number): () => void;
  /** Tells when a repository's records changed, never on a timer; answers how to stop. */
  watchRecords(changed: () => void): Promise<() => void>;
  /** Shows a line in the session's conversation, with the owner's words when they are its subject. */
  notice(sessionId: string, code: WorkNotice, shown?: NoticeShown): void;
  /**
   * Logs why something could not be saved, each try: without it a line such as
   * `work_turn_unrecorded` says that a save failed but nowhere why (pli_6e2c6336).
   */
  failed?(code: WorkNotice, tries: number, error: unknown): void;
  /** Why the repository has no work records yet, or null when that is not known. */
  notRaised?(repositoryRoot: string): string | null;
  /** Keeps the owner's messages until they are with their agent; absent, in memory alone. */
  readonly arrivals?: Pick<
    WorkArrivals,
    "left" | "leftUnread" | "keep" | "settled" | "unsure" | "later" | "textOf"
  >;
  newItemId(): string;
  /** The pauses of turns on outdated settings (ADR-1076); absent, a turn runs until it ends. */
  readonly pauses?: Pick<
    TurnPauses,
    "opened" | "outdated" | "heard" | "follow" | "ended" | "wentOn" | "exited"
  >;
  /**
   * What the session's transcript shows of the message, for the turn that ended with `lastWords`;
   * null when there is none Lervo can read.
   */
  given?(arrival: WorkArrival, lastWords: string | null): Promise<MessageShown | null>;
}

/**
 * What could not be saved, or cannot be recorded in this repository yet. `work_turn_late`: a turn's
 * end took the records past the core link's bound, so its names and the turns it starts come late
 * (rule_71ba2fb3). `work_waits_for_memory`: the agent's next turn waits for this computer's memory, for
 * the reason it carries (pli_e350d104). `work_message_unsure`: nobody
 * knows whether the agent got the owner's message, which the line shows. `work_mentions` shows no
 * line: it says which names of the turn's messages a record backs (rule_5a63f674); nor does
 * `work_next`, which says which records the turn named as its next steps (ADR-0731).
 */
export type WorkNotice =
  | "work_stop_unsaved"
  | "work_message_unrecorded"
  | "work_message_unsure"
  | "work_call_unrecorded"
  | "work_turn_unrecorded"
  | "work_turn_late"
  | "work_waits_for_memory"
  | "owner_words_unsaved"
  | "work_inactive"
  | "work_mentions"
  | "work_next";

/**
 * What a line shows: the beginning of a message of the owner's with its number, by which the same
 * message is one line however often it is told, why a repository's records are not active or a turn
 * waits for memory, or the
 * backed names of a turn, each as `<agent ID> <item ID>`, or the fixed code of why something could
 * not be saved.
 */
export type NoticeShown =
  | { readonly text: string; readonly message: string }
  | { readonly reason: string }
  | { readonly code: string }
  | (Readonly<Record<`mention${number}`, string>> & { readonly turn?: "true" });
