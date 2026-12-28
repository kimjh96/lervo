// The native conversation's decoding contract (Lervo ADE sessions, "Native conversation"): what a
// provider adapter decodes from its structured stream and reads from its own transcript.
import type { HostedImageMark } from "./hosted-images.js";
import type { HostedSessionAdapter } from "./hosted-session.js";
import type { HostedToolDetail } from "./hosted-tool-detail.js";

/**
 * What a conversation item holds. Tool activity holds a bounded detail of what the call acted on
 * and showed; the provider's transcript keeps the full input and output.
 */
export type HostedDecodedContent =
  | {
      readonly kind: "user_message" | "agent_message" | "question";
      readonly text: string;
      /** What the conversation keeps of the images a user message carried. */
      readonly images?: readonly HostedImageMark[];
      /**
       * A question's choices, when the agent asked with them and the person can answer in the
       * interface (Lervo ADE sessions, "Questions").
       */
      readonly choices?: HostedChoices;
    }
  | {
      readonly kind: "tool_activity";
      readonly name: string;
      readonly status: "running" | "succeeded" | "failed";
      readonly calls: number;
      readonly detail?: HostedToolDetail;
      /**
       * A shell call's output, at most `MAX_TOOL_OUTPUT_CHARACTERS`, for the core within the
       * resident process. The core link removes it before the session host receives the item.
       */
      readonly output?: string;
      /**
       * The provider's ID for the call, for the core within the resident process, which joins it
       * to the claim Lervo made for the call. The core link removes it before the session host
       * receives the item.
       */
      readonly toolUseId?: string;
    }
  | {
      /** A message another agent session sent this one. */
      readonly kind: "peer_message";
      readonly from: string;
      readonly text: string;
      /** The conversation a turn crossed from, and how it relates to this one (ADR-0670). */
      readonly origin?: {
        readonly workspaceId: string;
        readonly relation?: "parent" | "sub" | "own";
      };
    }
  | {
      readonly kind: "lervo_notice";
      readonly code: string;
      readonly parameters: Readonly<Record<string, string | number | boolean>>;
    };

/** One question an agent asks with choices, as the provider's tool put it. */
export interface HostedQuestion {
  readonly question: string;
  /** A short label for the question, such as "Color". */
  readonly header: string;
  readonly multiSelect: boolean;
  readonly options: readonly { readonly label: string; readonly description: string }[];
}

/** The questions of one request, which one answer settles. */
export interface HostedChoices {
  readonly requestId: string;
  readonly questions: readonly HostedQuestion[];
}

/** One decoded change, in the order the session host applies it (the core-link protocol). */
export type HostedDecodedEvent =
  | { readonly kind: "status"; readonly event: "turn_started" | "question_asked" | "turn_finished" }
  | {
      readonly kind: "item" | "start";
      readonly content: HostedDecodedContent;
      readonly createdAtMs: number;
    }
  | { readonly kind: "delta"; readonly text: string }
  | { readonly kind: "finish" }
  | {
      /**
       * The turn was about to end with the answer just decoded, and a hook of the provider sent
       * the agent on. A provider that shows no hold never leads to one (ADR-0985).
       */
      readonly kind: "answer_held";
      readonly createdAtMs: number;
    };

/**
 * Translates one native conversation between the provider's structured stream and common
 * conversation events. It keeps its own state, such as a partial line, for one session.
 */
export interface HostedStreamDecoder {
  /** The bytes for the provider's standard input, and what to show for the user's text. */
  send(text: string): {
    readonly input: Uint8Array;
    readonly events: readonly HostedDecodedEvent[];
  };
  /** Decodes a chunk of standard output. A chunk may end anywhere, even inside a character. */
  output(chunk: Uint8Array): readonly HostedDecodedEvent[];
}

/**
 * A decoder that lets the person answer an agent's questions with choices (Lervo ADE sessions,
 * "Questions"). It answers what it cannot ask itself, so the provider never waits on it.
 */
export interface HostedQuestionAnswering {
  /** Encodes the person's answers to `requestId`, each by its question, with what to show. */
  answer(
    requestId: string,
    answers: Readonly<Record<string, string>>,
  ): { readonly input: Uint8Array; readonly events: readonly HostedDecodedEvent[] };
  /** Bytes the decoder must write without being asked, such as allowing a tool; empty when none. */
  takeReplies(): Uint8Array;
}

/** Whether `decoder` answers questions with choices. */
export function answersQuestions(
  decoder: HostedStreamDecoder,
): decoder is HostedStreamDecoder & HostedQuestionAnswering {
  return typeof (decoder as Partial<HostedQuestionAnswering>).answer === "function";
}

/** What a background task is, as the provider declares it; `other` for anything else. */
export type HostedBackgroundKind = "command" | "subagent" | "monitor" | "other";

/** Work the agent left running beyond its turn (Lervo ADE sessions, "In background"). */
export interface HostedBackgroundTask {
  /** The provider's own task ID; it never leaves the core and the session host. */
  readonly id: string;
  readonly kind: HostedBackgroundKind;
  /** The provider's words for the task, at most 200 characters; shown, never stored. */
  readonly description: string;
  /** When the decoder first saw the task. */
  readonly startedAtMs: number;
}

/**
 * A decoder that follows the provider's background work. Only a provider that reports when that
 * work starts and ends implements it, so an unobserved session never shows as idle by mistake.
 */
export interface HostedBackgroundReporting {
  /**
   * Every background task the provider runs now, at most 32, when output since the last call
   * changed them; null when nothing changed.
   */
  takeBackground(): readonly HostedBackgroundTask[] | null;
}

/** Whether `decoder` follows the provider's background work. */
export function reportsBackground(
  decoder: HostedStreamDecoder,
): decoder is HostedStreamDecoder & HostedBackgroundReporting {
  return typeof (decoder as Partial<HostedBackgroundReporting>).takeBackground === "function";
}

/**
 * What a turn does between its visible items (Lervo ADE sessions, "Working line"): thinking,
 * waiting for the model, compacting its context, retrying a failed request (with the attempt), or
 * simply working, which the interface names without claiming more.
 */
export type HostedTurnActivity =
  | { readonly state: "working" | "thinking" | "waiting" | "compacting" }
  | {
      readonly state: "retrying";
      readonly attempt: number;
      /** The most attempts the provider makes, when it says. */
      readonly maxAttempts?: number;
      /** How long the provider waits before this attempt, in milliseconds, when it says. */
      readonly delayMs?: number;
    };

/** A decoder that follows what its turn does between items. */
export interface HostedActivityReporting {
  /** What the turn does now, when output since the last call changed it; null otherwise. */
  takeActivity(): HostedTurnActivity | null;
}

/** Whether `decoder` follows what its turn does between items. */
export function reportsActivity(
  decoder: HostedStreamDecoder,
): decoder is HostedStreamDecoder & HostedActivityReporting {
  return typeof (decoder as Partial<HostedActivityReporting>).takeActivity === "function";
}

/** How a turn ended (ADR-0700). */
export type HostedTurnEnd =
  | { readonly kind: "normal" | "failed" }
  /** The person stopped it. */
  | { readonly kind: "stopped" }
  /** It met the provider's usage limit; `until` is the reset time the provider named, if any. */
  | { readonly kind: "limited"; readonly until: string | null };

/** A decoder that says how each of its turns ended. */
export interface HostedTurnEndReporting {
  /** The ends of the turns that finished since the last call, in order. */
  takeTurnEnds(): readonly HostedTurnEnd[];
}

/** Whether `decoder` says how its turns ended. */
export function reportsTurnEnds(
  decoder: HostedStreamDecoder,
): decoder is HostedStreamDecoder & HostedTurnEndReporting {
  return typeof (decoder as Partial<HostedTurnEndReporting>).takeTurnEnds === "function";
}

/**
 * A decoder that says which agent messages ended a model answer: the model stopped there, whether
 * its turn ended or a hook then held it and sent the agent on. The conversation showed each one
 * as its answer, so what is carried from the turn keeps them, with or without a name in them.
 */
export interface HostedAnswerEndReporting {
  /** The texts of the messages that ended an answer since the last call, oldest first. */
  takeAnswerEnds(): readonly string[];
}

/** Whether `decoder` says which messages ended a model answer. */
export function reportsAnswerEnds(
  decoder: HostedStreamDecoder,
): decoder is HostedStreamDecoder & HostedAnswerEndReporting {
  return typeof (decoder as Partial<HostedAnswerEndReporting>).takeAnswerEnds === "function";
}

/**
 * A decoder whose provider shows when it takes up work: a message it was given, or a turn it begins
 * by itself. A message given while a turn runs may join that turn or start the next one, so only
 * this tells whether a turn's end is also the end of what was given meanwhile. A provider that
 * shows nothing of it does not implement this.
 */
export interface HostedUptakeReporting {
  /**
   * Where the provider took up work since the last call, oldest first: each number counts the turns
   * that ended since that call before it, so it stands before the end with that index in
   * {@link HostedTurnEndReporting.takeTurnEnds}. Both are taken together.
   */
  takeUptakes(): readonly number[];
}

/** Whether `decoder`'s provider shows when it takes up work. */
export function reportsUptakes(
  decoder: HostedStreamDecoder,
): decoder is HostedStreamDecoder & HostedUptakeReporting {
  return typeof (decoder as Partial<HostedUptakeReporting>).takeUptakes === "function";
}

/** A hosted-session adapter whose provider supports the native conversation. */
export interface HostedStreamDecoding {
  createStreamDecoder(): HostedStreamDecoder;
}

/** One complete item of a provider's own transcript, as the native conversation shows it. */
export interface HostedTranscriptItem {
  readonly content: HostedDecodedContent;
  readonly createdAtMs: number;
  /**
   * The agent message its turn ended with, when the provider's transcript shows that the turn
   * is over, not only that the model stopped: a hook may still send the agent on. A reader that
   * cannot tell omits it, so its absence never means the turn still runs.
   */
  readonly endsTurn?: true;
  /**
   * The agent message a model answer ended with ({@link HostedAnswerEndReporting}), set on a turn's
   * end too. A reader that cannot tell omits it.
   */
  readonly endsAnswer?: true;
  /**
   * The answer after which a hook of the provider kept the turn open: what the agent writes from
   * here to the turn's end follows an answer already shown, as after a stream decoder's
   * `answer_held` event (ADR-0985). A reader that cannot tell omits it.
   */
  readonly answerHeld?: true;
  /**
   * Where a read can resume to continue right after this item ({@link HostedTranscriptResuming}):
   * an opaque mark, set only where every item before it is final, so a later read from the mark
   * yields what a whole read yields after the item. A reader that cannot resume omits it.
   */
  readonly resumeAfter?: string;
}

/**
 * A hosted-session adapter that reads its provider's own transcript of a session: the canonical
 * conversation, which includes turns from either conversation mode (invariant 4). The session
 * host rebuilds the native conversation's index from it.
 */
export interface HostedTranscriptReading {
  /**
   * The session's items, oldest first; none when the provider kept no transcript. With `sinceMs`,
   * items created before that time may be left out: a reader that can find where they end starts
   * there, so a read costs what came since, not the session's whole history. So may an item made
   * of more than one record when the first lies before the start, such as a tool's activity whose
   * call began well before the time and ended after it; the agent's and the person's messages are
   * each one record and are never left out.
   */
  readTranscript(session: {
    readonly sessionId: string;
    readonly workingDirectory: string;
    readonly sinceMs?: number;
  }): AsyncIterable<HostedTranscriptItem>;
}

/**
 * A transcript reader that continues a read from an item's {@link HostedTranscriptItem.resumeAfter}
 * mark, so a read of a long session costs what came after the mark, not the session's history
 * (rule_e340d7b8, ADR-0824).
 */
export interface HostedTranscriptResuming {
  /**
   * The session's items after the mark, oldest first, or null when the mark no longer names a
   * point of the session's transcript: the transcript was replaced, cut, or is gone, or the mark is
   * not one this reader made. The caller then reads the transcript whole.
   */
  resumeTranscript(session: {
    readonly sessionId: string;
    readonly workingDirectory: string;
    readonly after: string;
  }): Promise<AsyncIterable<HostedTranscriptItem> | null>;
}

/** Whether `adapter` can resume a read of its provider's transcript from a mark. */
export function hasTranscriptResumer(
  adapter: HostedSessionAdapter,
): adapter is HostedSessionAdapter & HostedTranscriptResuming {
  return typeof (adapter as Partial<HostedTranscriptResuming>).resumeTranscript === "function";
}

/** Whether `adapter` can read its provider's transcript. */
export function hasTranscriptReader(
  adapter: HostedSessionAdapter,
): adapter is HostedSessionAdapter & HostedTranscriptReading {
  return typeof (adapter as Partial<HostedTranscriptReading>).readTranscript === "function";
}

/**
 * A hosted-session adapter that can measure and remove its provider's record of a session. A
 * session the core prepared but that never ran, such as a newly hired agent's, has none, and a
 * provider fails a resume of it before its first turn. A record grows with every resumed turn, so
 * the core starts a new session past a bound and removes the old record (ADR-0821).
 */
export interface HostedSessionRecords {
  /**
   * The size in bytes of the provider's record of the session that a resume continues, or null
   * when the provider holds none.
   */
  sessionRecordBytes(session: {
    readonly sessionId: string;
    readonly workingDirectory: string;
  }): Promise<number | null>;
  /**
   * Whether the provider keeps anything {@link removeSessionRecord} would remove. That may be more
   * than the record a resume continues, and what it keeps beside that record may outlast it.
   */
  keepsSessionRecord(session: {
    readonly sessionId: string;
    readonly workingDirectory: string;
  }): Promise<boolean>;
  /** Removes the provider's record of the session; a record already gone is no failure. */
  removeSessionRecord(session: {
    readonly sessionId: string;
    readonly workingDirectory: string;
  }): Promise<void>;
}

/** Whether `adapter` can measure and remove its provider's record of a session. */
export function hasSessionRecords(
  adapter: HostedSessionAdapter,
): adapter is HostedSessionAdapter & HostedSessionRecords {
  const records = adapter as Partial<HostedSessionRecords>;
  return (
    typeof records.sessionRecordBytes === "function" &&
    typeof records.keepsSessionRecord === "function" &&
    typeof records.removeSessionRecord === "function"
  );
}

/**
 * A hosted-session adapter whose provider reads its settings file only as it starts, so a session
 * that keeps running keeps the settings it started from (ADR-1065).
 */
export interface HostedSettingsReading {
  /**
   * Whether a session that started from the settings file `content` runs on a setting that a launch
   * writes otherwise now. Hook handlers do not count: they run whichever version of Lervo is installed.
   */
  settingsOutdated(content: string): boolean;
}

/** Whether `adapter` can tell that a session runs on outdated settings. */
export function readsSettings(
  adapter: HostedSessionAdapter,
): adapter is HostedSessionAdapter & HostedSettingsReading {
  return typeof (adapter as Partial<HostedSettingsReading>).settingsOutdated === "function";
}

/** Whether `adapter` can decode the native conversation it declares. */
export function hasStreamDecoder(
  adapter: HostedSessionAdapter,
): adapter is HostedSessionAdapter & HostedStreamDecoding {
  return typeof (adapter as Partial<HostedStreamDecoding>).createStreamDecoder === "function";
}
