import type { ConversationItem } from "@lervo/session-host-contract";
import type { MessageDescriptor } from "react-intl";

/**
 * How much a notice asks of the person (ADE design patterns, "Severity is the sentence's"):
 * information, where nothing was lost and nothing is asked; a warning, where something may not
 * happen unless the person acts; a failure, where something did not happen.
 */
export type NoticeSeverity = "info" | "warning" | "failure";

/** A notice's words and their severity, set together so a sentence never lacks one. */
export interface NoticeSentence {
  readonly message: MessageDescriptor;
  readonly severity: NoticeSeverity;
}

/** An unknown problem is never quieter than a known one. */
export const unknownSeverity: NoticeSeverity = "warning";

/**
 * A message of the owner's of which nobody can tell whether the agent got it: the person may need
 * to send it again (`UnsureMessage`).
 */
export const unsureSentence: NoticeSentence = {
  message: { id: "notice.work_message_unsure" },
  severity: "warning",
};

/**
 * The sentence of each Lervo notice code the interface knows. The core's codes are an open set, so
 * an unknown code shows the sentence it carries, or `UnknownNotice`'s own, as a warning.
 */
export const noticeMessages: Readonly<Record<string, NoticeSentence>> = {
  conversation_item_invalid: {
    message: { id: "notice.conversation_item_invalid" },
    severity: "failure",
  },
  core_decoding_failed: { message: { id: "notice.core_decoding_failed" }, severity: "failure" },
  core_decoding_slow: { message: { id: "notice.core_decoding_slow" }, severity: "info" },
  core_link_unavailable: { message: { id: "notice.core_link_unavailable" }, severity: "warning" },
  message_not_given: { message: { id: "notice.message_not_given" }, severity: "failure" },
  provider_turn_failed: { message: { id: "notice.provider_turn_failed" }, severity: "failure" },
  stop_unkept: { message: { id: "notice.stop_unkept" }, severity: "failure" },
  stop_unsaved: { message: { id: "notice.stop_unsaved" }, severity: "warning" },
  stopped_with_work: { message: { id: "notice.stopped_with_work" }, severity: "info" },
  stopped_work_left: { message: { id: "notice.stopped_work_left" }, severity: "info" },
  turn_stopped: { message: { id: "notice.turn_stopped" }, severity: "info" },
  turns_waiting: { message: { id: "notice.turns_waiting" }, severity: "info" },
  work_message_unsure: unsureSentence,
  work_turn_late: { message: { id: "notice.work_turn_late" }, severity: "info" },
};

/**
 * `work_inactive`'s two sentences: an upgrade that waits has lost nothing, and one that failed has.
 */
export const workInactiveSentences = {
  upgrading: { message: { id: "notice.work_inactive.upgrading" }, severity: "info" },
  failed: { message: { id: "notice.work_inactive.failed" }, severity: "failure" },
} as const satisfies Record<string, NoticeSentence>;

/**
 * `command_outgrew_memory`'s two sentences: Lervo ended a command for the memory it took, and all
 * of it ended, or some of it may still run (`OutgrownCommandLine`).
 */
export const outgrownCommandSentences = {
  ended: { message: { id: "notice.command_outgrew_memory" }, severity: "failure" },
  left: { message: { id: "notice.command_outgrew_memory.left" }, severity: "failure" },
} as const satisfies Record<string, NoticeSentence>;

/**
 * `work_waits_for_memory`'s sentences, by the reason the core gives for why the agent's next turn
 * waits (turns the core starts, rule 15): the computer is critically short of memory, its memory
 * could not be read, or turns that waited for either go first. The turn starts by itself, so
 * nothing is lost and nothing is asked.
 */
export const memoryWaitSentences: Readonly<Record<string, NoticeSentence>> = {
  critical: { message: { id: "notice.work_waits_for_memory.critical" }, severity: "info" },
  level_unread: { message: { id: "notice.work_waits_for_memory.level_unread" }, severity: "info" },
  behind_others: {
    message: { id: "notice.work_waits_for_memory.behind_others" },
    severity: "info",
  },
};

/** The same wait for a reason the interface does not know: it says only that the turn waits. */
export const memoryWaitUnexplained: NoticeSentence = {
  message: { id: "notice.work_waits_for_memory" },
  severity: "info",
};

/** A notice that something could not be saved: with the core's fixed code for why, and without. */
export interface CodedNoticeSentences {
  readonly coded: NoticeSentence;
  readonly uncoded: NoticeSentence;
}

/**
 * The two sentences of each notice that something could not be saved or recorded: one with the
 * core's fixed code for why as its `code` parameter, and one that says no code came, from a failure
 * that carried none or a core from before the code. `work_turn_unrecorded` showed its code first
 * (pli_c7cb2628); the others received it and did not show it, and two were sent with no error at
 * all (pli_13092416).
 */
export const codedNoticeSentences: Readonly<Record<string, CodedNoticeSentences>> = {
  owner_words_unsaved: {
    coded: { message: { id: "notice.owner_words_unsaved" }, severity: "warning" },
    uncoded: { message: { id: "notice.owner_words_unsaved.uncoded" }, severity: "warning" },
  },
  work_call_unrecorded: {
    coded: { message: { id: "notice.work_call_unrecorded" }, severity: "warning" },
    uncoded: { message: { id: "notice.work_call_unrecorded.uncoded" }, severity: "warning" },
  },
  work_message_unrecorded: {
    coded: { message: { id: "notice.work_message_unrecorded" }, severity: "warning" },
    uncoded: { message: { id: "notice.work_message_unrecorded.uncoded" }, severity: "warning" },
  },
  work_stop_unsaved: {
    coded: { message: { id: "notice.work_stop_unsaved" }, severity: "warning" },
    uncoded: { message: { id: "notice.work_stop_unsaved.uncoded" }, severity: "warning" },
  },
  work_turn_unrecorded: {
    coded: { message: { id: "notice.work_turn_unrecorded" }, severity: "warning" },
    uncoded: { message: { id: "notice.work_turn_unrecorded.uncoded" }, severity: "warning" },
  },
};

const memoryWaitSentenceOf = (reason: unknown): NoticeSentence =>
  (typeof reason === "string" && Object.hasOwn(memoryWaitSentences, reason)
    ? memoryWaitSentences[reason]
    : undefined) ?? memoryWaitUnexplained;

/** The sentence of a notice, or none for a code the interface does not know. */
export function noticeSentenceOf(
  item: Extract<ConversationItem, { kind: "lervo_notice" }>,
): NoticeSentence | undefined {
  if (item.code === "work_inactive")
    return item.parameters.reason === undefined
      ? workInactiveSentences.upgrading
      : workInactiveSentences.failed;
  if (item.code === "work_waits_for_memory") return memoryWaitSentenceOf(item.parameters.reason);
  const twoSentences = Object.hasOwn(codedNoticeSentences, item.code)
    ? codedNoticeSentences[item.code]
    : undefined;
  if (twoSentences !== undefined)
    return typeof item.parameters.code === "string" ? twoSentences.coded : twoSentences.uncoded;
  return Object.hasOwn(noticeMessages, item.code) ? noticeMessages[item.code] : undefined;
}

/**
 * What new work started without, told after the fact (`StartNotice`): the Product Owner the start
 * card proposed, which Lervo could not hire, or claims, which it could not set up, so the work's
 * writes may collide with another's.
 */
export const startNoticeMessages = {
  product_owner: { message: { id: "notice.start.hire_failed" }, severity: "failure" },
  coordination: { message: { id: "notice.start.coordination_unavailable" }, severity: "warning" },
} as const satisfies Record<string, NoticeSentence>;

/**
 * What the work's base started from (`BaseNotice`). A base the repository decides, with no
 * upstream or no default branch, has lost nothing; a base that may be behind or lacks Lervo's
 * knowledge commits may need the person.
 */
export const baseNoticeMessages: Readonly<Record<string, NoticeSentence>> = {
  base_unresolved: { message: { id: "notice.workspace_base.base_unresolved" }, severity: "info" },
  no_upstream: { message: { id: "notice.workspace_base.no_upstream" }, severity: "info" },
  fetch_failed: { message: { id: "notice.workspace_base.fetch_failed" }, severity: "warning" },
  knowledge_state_unreadable: {
    message: { id: "notice.workspace_base.knowledge_state_unreadable" },
    severity: "warning",
  },
  replay_incomplete: {
    message: { id: "notice.workspace_base.replay_incomplete" },
    severity: "warning",
  },
};
