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
  work_call_unrecorded: { message: { id: "notice.work_call_unrecorded" }, severity: "warning" },
  work_message_unrecorded: {
    message: { id: "notice.work_message_unrecorded" },
    severity: "warning",
  },
  work_message_unsure: unsureSentence,
  work_turn_late: { message: { id: "notice.work_turn_late" }, severity: "info" },
  owner_words_unsaved: { message: { id: "notice.owner_words_unsaved" }, severity: "warning" },
  work_stop_unsaved: { message: { id: "notice.work_stop_unsaved" }, severity: "warning" },
};

/**
 * `work_inactive`'s two sentences: an upgrade that waits has lost nothing, and one that failed has.
 */
export const workInactiveSentences = {
  upgrading: { message: { id: "notice.work_inactive.upgrading" }, severity: "info" },
  failed: { message: { id: "notice.work_inactive.failed" }, severity: "failure" },
} as const satisfies Record<string, NoticeSentence>;

/**
 * `work_turn_unrecorded`'s two sentences: one with the core's fixed code for why, and one that says
 * no code came, from a failure that carried none or a core from before the code (pli_c7cb2628).
 */
export const workTurnUnrecordedSentences = {
  coded: { message: { id: "notice.work_turn_unrecorded" }, severity: "warning" },
  uncoded: { message: { id: "notice.work_turn_unrecorded.uncoded" }, severity: "warning" },
} as const satisfies Record<string, NoticeSentence>;

/** The sentence of a notice, or none for a code the interface does not know. */
export function noticeSentenceOf(
  item: Extract<ConversationItem, { kind: "lervo_notice" }>,
): NoticeSentence | undefined {
  if (item.code === "work_inactive")
    return item.parameters.reason === undefined
      ? workInactiveSentences.upgrading
      : workInactiveSentences.failed;
  if (item.code === "work_turn_unrecorded")
    return typeof item.parameters.code === "string"
      ? workTurnUnrecordedSentences.coded
      : workTurnUnrecordedSentences.uncoded;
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
