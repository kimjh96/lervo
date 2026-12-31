// What the work room needs from this host (ADR-0700), as ports the composition point wires:
// work-room-ports.ts reads them from this host's stores, Git, and transcripts.
import type {
  BackedName,
  LandedFollows,
  LandedRange,
  ShownNextStep,
  WorkAgent,
  WorkLedger,
  WorkMove,
} from "@lervo/repository-knowledge";

import type { JoinFailure } from "./room-join-failures.js";
import type { TeamOf } from "./room-context.js";
import type { RoomContext } from "./room-delivery.js";
import type { TurnMemoryPort } from "./turn-memory-gate.js";
import type { WorkCallTrace } from "./work-call-traces.js";
import type { WorkLook } from "./work-look-cost.js";
import type { RunEndsPort } from "./work-run-ends-watch.js";
import type { WorkTurnEndCost } from "./work-turn-end-cost.js";
import type { Addressed } from "./room-turn.js";
import type { ClaimedPushes, TurnPushesUnread } from "./work-pushed-marker.js";
import type { KeepPushed } from "./work-pushed-checks.js";
import type { DefaultBranchReading, LandedReading } from "./work-landed.js";
import type {
  HandedRunFiles,
  HandedRunnerStop,
  HandedRunReading,
  HandedRunWait,
} from "./work-wait-files.js";
import type { WorkExchange } from "./work-words-store.js";
import type { OriginWords } from "./work-origin-words.js";
import type { WorkOffers } from "./work-turn-offers.js";

export interface OwnerDelegatePort {
  /** The owner's delegate and the conversation it works in now; null when there is none. */
  of(root: string, ledger: WorkLedger): Promise<WorkAgent | null>;
  /** The delegate could not be read, so what the owner holds called nobody this pass. */
  unreadable(root: string, error: unknown): void;
}

/**
 * Why a turn's commits could not be read (pli_16a8adf0). `no_worktree`: Lervo names no worktree for
 * the session, as for one it did not launch. `worktree_unreadable`: the lookup of its worktree
 * failed. `git_unreadable`: Git could not list the worktree's commits. `start_unseen`: nobody saw
 * the turn begin, so nobody can say which of the session's commits are its own (pli_8fc41267).
 */
export type TurnCommitsUnknown =
  "no_worktree" | "worktree_unreadable" | "git_unreadable" | "start_unseen";

/** Whether a turn's agent made a commit of its own that changes files, or why nobody can say. */
export type TurnCommits =
  | boolean
  | {
      readonly unknown: TurnCommitsUnknown;
      /** What the failed lookup threw. */ readonly error?: unknown;
    };

/** A turn end whose commits could not be read: the record it was for, its agent, and why. */
export interface TurnCommitsUnread {
  readonly itemId: string | null;
  readonly agentId: string;
  /** The digest of the turn's session, or null when it is unknown. */
  readonly session: string | null;
  readonly reason: TurnCommitsUnknown;
  /** What the failed lookup threw, for `worktree_unreadable`. */
  readonly error?: unknown;
}

/** The calls offered to running turns, which their next tool call tells (ADR-0700). */
export interface WorkOfferPort extends Pick<WorkOffers, "of" | "offer" | "told" | "clear"> {
  /** An offer could not be written, read, or removed; its call waits for the turn to end. */
  failed(error: unknown): void;
}

export interface WorkRoomPorts {
  /** The repositories whose records this host serves. */
  roots(): Promise<readonly string[]>;
  /** What the runners of run waits left (ADR-0730), in the waits' order; their files by default. */
  handedRunsLeft?(
    root: string,
    waits: readonly HandedRunWait[],
  ): Promise<readonly HandedRunReading[]>;
  /** The run waits whose files this host keeps; its files by default. */
  handedRuns?(root: string): Promise<readonly HandedRunFiles[]>;
  /** Watches for ends that runners leave unwritten (ADR-1049). Absent where nothing watches. */
  runEnds?: RunEndsPort;
  /** Asks the runner of a wait nobody waits for to end its program; what that did. */
  stopRunner?(root: string, files: HandedRunFiles): Promise<HandedRunnerStop>;
  ledger(root: string): Promise<WorkLedger>;
  /**
   * A look read a repository's records: what agents handed Lervo and still wait for is taken from
   * them for the app to show. Absent where no app shows it.
   */
  recordsRead?(root: string, ledger: WorkLedger): void;
  /** A look listed the repositories it serves. Absent where no app shows what is read of them. */
  rootsListed?(roots: readonly string[]): void;
  /**
   * Where a repository's work events stand: a number that changes with each of them, or null when
   * that is not known, so every look reads the repository (ADR-0980). Absent where nothing watches.
   */
  recordsHead?(root: string): number | null;
  /**
   * Who the records the owner holds call (ADR-0768). Absent where no agents are read, so nobody is
   * called.
   */
  ownerDelegate?: OwnerDelegatePort;
  /** The records of a repository could not be read; the owner's list says so. */
  unreadable(root: string, error: unknown): void;
  /** Decides a move from the latest records and writes all of it, or none. */
  move(
    root: string,
    decide: (ledger: WorkLedger) => WorkMove,
    providerSessionDigest?: string | null,
  ): Promise<WorkMove>;
  /**
   * What the core knows of a conversation, or null when it cannot be loaded. The team comes from
   * `teamOf` where a caller loads several conversations and reads each team once.
   */
  contextOf(workspaceId: string, teamOf?: TeamOf): Promise<RoomContext | null>;
  /** What a conversation an agent started opens with, while its session has not opened. */
  opening(workspaceId: string, agentId: string): Promise<string | null>;
  /**
   * Whether a turn of the session runs; with `at`, only one that may have run then, which began by
   * that time or whose beginning was not seen.
   */
  runs(sessionId: string, at?: string): boolean;
  /**
   * Whether an end of the session came and is not judged yet: nothing goes to it before that end
   * is judged, with its own words and on the calls its own turn was told (pli_3c0801e7).
   */
  judging(sessionId: string): boolean;
  /**
   * Whether the owner's stop of the agent, or of the session for a conversation that cannot be read,
   * could not be saved: nothing starts for the agent until the owner writes (ADR-0700).
   */
  stopUnsaved(agent: { workspaceId: string; agentId: string }, sessionId: string | null): boolean;
  /**
   * Whether this process gives calls out. False once the app asked another process for the turns
   * (`turns.unwatch`, pli_3c8d04bb): the session host drops what this one gives, so it does not look.
   */
  handsOut(): boolean;
  /**
   * The calls offered to running turns (ADR-0700); absent where no hook takes them, so a call waits
   * for its agent's turn to end.
   */
  offers?: WorkOfferPort;
  /**
   * How short of memory this computer is, and what waits for it (pli_e350d104). Absent where Lervo
   * reads no such level, so turns start whatever the memory is.
   */
  memory?: TurnMemoryPort;
  /**
   * What became of a call at a look: it went out, or why it did not, each outcome of its revision
   * once (pli_14bd4574). Absent where nothing keeps them.
   */
  callTraced?(trace: WorkCallTrace): void;
  /**
   * A look that failed before it reached a call: the list of repositories, or a repository's
   * records that read but whose waits, landings, or owner could not be settled. The look goes on with
   * the next repository, and the calls left are looked at again at the next look (pli_14bd4574).
   * Absent where nothing keeps them.
   */
  lookFailed?(error: unknown): void;
  /**
   * What each look read and how long it took, failed looks too (pli_0f27aa00). Absent where nothing
   * keeps them.
   */
  looked?(look: WorkLook): void;
  /**
   * How long each part of a turn's end took to judge and save, one that failed too (pli_8dca1c5b).
   * Absent where nothing keeps them.
   */
  turnEndTimed?(cost: WorkTurnEndCost): void;
  /**
   * Whether the session's agent made a commit of its own that changes files in this turn, or why
   * that could not be read. `sinceMs` is when the turn began, null when nobody saw that.
   */
  changedFiles(sessionId: string, sinceMs: number | null): Promise<TurnCommits>;
  /**
   * A turn end whose commits could not be read, which rule 2 does not send up (pli_16a8adf0).
   * Absent where nothing keeps it.
   */
  commitsUnknown?(unread: TurnCommitsUnread): void;
  /**
   * A turn's end whose words could not be kept with the records it reached (pli_37505f40): its calls
   * still carry them from memory, and a later session does not read them. Absent where nothing keeps
   * it.
   */
  wordsUnkept?(error: unknown): void;
  /**
   * Of each of `commits`, the commits whose approval covers it, as the repository's Git says: what
   * a merge lands, and of `approved`, a rebased copy or a later commit main holds that carries it; and those of
   * `approved` that had landed before the result was built on them.
   */
  landed(
    root: string,
    commits: readonly (string | null)[],
    approved?: readonly (string | null)[],
  ): Promise<LandedReading>;
  /**
   * Whether each landed head has the commit its reviewer approved in its history, as Git says; a
   * pair without an answer is left out.
   */
  landedFollows(root: string, ranges: readonly LandedRange[]): Promise<LandedFollows>;
  /**
   * Which commits the default branch holds, and which Git gave no answer for (ADR-0737); absent
   * where nothing reads Git, so no result has the landing wait and none closes by landing.
   */
  onMain?(root: string, commits: readonly string[]): Promise<DefaultBranchReading>;
  /**
   * The heads the session's checkout pushed since its last turn end read them, claimed (ADR-0789);
   * absent, or null, where no hook names them, so no record lands by a push. It rejects when the
   * session's worktree could not be looked up or its marker could not be claimed.
   */
  pushed?(sessionId: string): Promise<ClaimedPushes | null>;
  /** Keeps the heads a saved turn end pushed until their checks are read (ADR-0896). */
  keepPushed?: KeepPushed;
  /**
   * A turn end whose pushed heads could not be read or kept (pli_9fdc9c26). The marker stays, so the next
   * end reads it again. Absent where nothing keeps it.
   */
  pushesUnknown?(unread: TurnPushesUnread): void;
  /**
   * The last message of the session's agent, from its transcript: the words of the turn that ran at
   * `since`, with the earlier messages `named` accepts. The read starts at `since`, so it costs what
   * the session wrote after the change and never the whole transcript (pli_03e6289a).
   */
  lastMessage(sessionId: string, since: string, named: Addressed): Promise<string | null>;
  /**
   * The words kept with a record, among them each `done --problem` reason (pli_58e7f215); absent
   * where nothing keeps words, so a call carries no reason.
   */
  reasons?(itemId: string): Promise<readonly WorkExchange[]>;
  /**
   * ADR-0882: the owner's words a record comes from, by the item ID its message took; absent where
   * nothing keeps them, so a call says it could not show them.
   */
  ownerWords?(root: string, origin: string): Promise<OriginWords>;
  /**
   * What a saved turn's end said of its names: the backed ones with their records; the rest it named
   * are unbacked. Not told of a turn that named no other agent, or whose end was not saved.
   */
  mentioned(sessionId: string, backed: readonly BackedName[]): void;
  /**
   * The records a saved turn's end named as its next steps, as the ledger holds them, empty for
   * `none` (ADR-0731). Not told of a turn that named none, so the surface shows nothing for it.
   */
  nextNamed?(sessionId: string, next: readonly ShownNextStep[]): void;
  /**
   * A held turn end judged before a call went out could not be saved: its session shows that the
   * end was not recorded, as an end the link could not save does (pli_76a1a262), and the error is
   * logged (pli_6e2c6336).
   */
  unrecorded(sessionId: string, error: unknown): void;
  newItemId(): string;
  /** The digest that names a session in the records, by its own provider; null when unknown. */
  sessionDigest(sessionId: string): Promise<string | null>;
  /**
   * Why the core last refused to start the agent's session in the conversation, while recent and
   * when it refused with `code`, the code the delivery failed with.
   */
  joinFailure(workspaceId: string, agentId: string, code: string): JoinFailure | null;
  now(): string;
}
