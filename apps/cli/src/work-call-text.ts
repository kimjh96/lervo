// The text of a turn a work record starts (ADR-0700): what the other agent wrote, then the record
// as it is now. The record comes from the ledger at the moment the turn is made, so a message that
// waited never hides that the work has moved on since.
import { messageText } from "@lervo/message-catalog";
import {
  type ApprovalBeside,
  approvalsBeside,
  calledByHandedWaitEnd,
  landedPushOf,
  leavingTakes,
  unapprovedWords,
  type WorkCause,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
  type WorkWait,
  MAXIMUM_WAIT_MINUTES,
} from "@lervo/repository-knowledge";

import type { QuestionTold } from "./work-answer-words.js";
import {
  CALL_MARK as MARK,
  type CallText,
  type OwnerWordsAt,
  readWholeCall,
} from "./work-call-forms.js";
import { askedHead } from "./work-closed-words.js";
import { holdingText } from "./work-holding-text.js";
import { type LandedReading, landedMissText } from "./work-landed.js";
import type { OriginBlock } from "./work-origin-words-text.js";
import type { QuestionAsked } from "./work-question-words.js";
import { handedWaitWhy } from "./work-wait-text.js";

/** What parts a call's parts. */
const SEPARATOR = "\n\n";

/** The most characters of a result's title in a call told in brief. */
const BRIEF_TITLE_CHARACTERS = 60;

export interface WorkCallMessage {
  /** Who wrote it, as the conversation shows them; null for Lervo's own word. */
  readonly from: { readonly name: string; readonly role: string } | null;
  readonly text: string;
  /** The conversation it was written in, when that is another one. */
  readonly source?: string;
}

export type NameOf = (party: WorkParty) => string;

/** Who gave a result, on what, and its verdict. */
function resultLine(record: WorkRecord, title: string, nameOf: NameOf): string {
  const { verdict, commit } = record.result!;
  const said =
    verdict === "problem" ? "found a problem" : verdict === "approve" ? "approves" : "is done";
  return `- ${record.itemId} "${title}": ${nameOf(record.worker)} ${said}${commit === null ? "" : ` (${commit})`}`;
}

/** A result in a call told in brief: its title cut, and no word of what holds it. */
function briefResult(record: WorkRecord, nameOf: NameOf): string {
  const title = [...record.title];
  const cut =
    title.length <= BRIEF_TITLE_CHARACTERS
      ? record.title
      : `${title.slice(0, BRIEF_TITLE_CHARACTERS).join("")}…`;
  return resultLine(record, cut, nameOf);
}

/** How an approval the result does not show by itself stands to it, as the message names it. */
function relationOf(
  { commit: approved, counts, before }: ApprovalBeside,
  commit: string | null,
): "lands" | "landedBefore" | "earlierResult" | "none" {
  if (approved === null) return counts ? "none" : "earlierResult";
  if (counts && approved !== commit) return "lands";
  return before ? "landedBefore" : "none";
}

const approvalText = (beside: ApprovalBeside, commit: string | null, nameOf: NameOf): string =>
  messageText("work.approvalBeside", {
    by: nameOf(beside.by),
    commit: beside.commit ?? "none",
    on: beside.on ?? "none",
    relation: relationOf(beside, commit),
  });

/**
 * One result, with each approval the result does not show by itself: whether it counts, the record
 * it was said on when that is another work's (ADR-1026), and what still holds the result. So what the turn's end takes, or leaves open, is never silent (pli_a5c467f2).
 */
function result(
  ledger: WorkLedger,
  record: WorkRecord,
  { landed, misses }: LandedReading,
  nameOf: NameOf,
): string {
  const { commit } = record.result!;
  const reviews = approvalsBeside(ledger, record, landed).map((beside) =>
    approvalText(beside, commit, nameOf),
  );
  // pli_b62c4560: each word that holds it, by its reviewer, not only the review record.
  const held = unapprovedWords(ledger, record, commit, landed);
  if (held.length > 0)
    reviews.push(
      `it does not close: ${holdingText(held, nameOf).join("; ")}`,
      // pli_9d2c82ed: a merge Git would not count is never a silent reason the result stays open.
      ...landedMissText(misses.get(commit ?? "") ?? []),
    );
  const line = resultLine(record, record.title, nameOf);
  return reviews.length === 0 ? line : `${line}; ${reviews.join("; ")}`;
}

/**
 * How a wait on the record ended, when that is what calls now (pli_cd30d7e1), or when the worker
 * handed it and a later change calls before its end was told (pli_ef4d5cad).
 */
function waitEnded(ledger: WorkLedger, record: WorkRecord): WorkWait | null {
  const wait = ledger.waits.get(record.itemId);
  if (wait === undefined) return null;
  return wait.endedAt === record.revision || calledByHandedWaitEnd(ledger, record) ? wait : null;
}

/** Why the record calls now, in one line for the agent that reads it. */
function why(
  ledger: WorkLedger,
  record: WorkRecord,
  shown: readonly WorkRecord[],
  nameOf: NameOf,
  waitOutput: string | null,
): string {
  // ADR-0768: only the owner's delegate is called on what the owner holds.
  if (record.with.kind === "owner")
    return `The owner holds this work (${ownerReason(record, ledger.causes.get(record.itemId))}), and you act for the owner. Take its result with \`lervo work done ${record.itemId}\`, send it back with \`lervo work return ${record.itemId} --reason <text>\` (an answer takes \`--answer <text>\` instead), or drop it with \`lervo work drop ${record.itemId}\`. What you leave stays in the owner's list.`;
  if (record.result !== null && !leavingTakes(record))
    return `This result came up to you: ${nameOf(record.requester)}, who asked for it, sent it back before. Take it with \`lervo work done ${record.itemId}\`, or send it back with \`lervo work return ${record.itemId} --reason <text>\`; leaving it sends it one step up.`;
  if (record.result !== null)
    return `This result is yours to take or to send back. Take it with \`lervo work done ${record.itemId}\`, or by leaving it as this turn ends; send it back with \`lervo work return ${record.itemId} --reason <text>\`.`;
  if (record.question)
    return `${nameOf(record.worker)} asks you. Answer with \`lervo work return ${record.itemId} --answer <text>\`; they read it with the record at once.`;
  // ADR-0789: a push of this work reached the default branch, and the record names no result.
  const pushed = landedPushOf(ledger, record);
  if (pushed !== null)
    return `Your push of ${pushed.ref} at ${pushed.commit} is on the default branch now, and this record has no result commit. If it carried this work and the done-when is met, take it with \`lervo work done ${record.itemId} --commit ${pushed.commit} --branch main --learned <lesson>\`, and with \`--message <text>\` when another agent asked for it; if more remains, go on; if it carried other work, end.`;
  const wait = waitEnded(ledger, record);
  // A wait the agent handed Lervo ended (ADR-0730): it says how.
  const handed = wait?.on == null ? null : handedWaitWhy(wait, waitOutput);
  if (handed !== null) return handed;
  const minutes = `${MAXIMUM_WAIT_MINUTES} minutes`;
  // pli_16a8adf0: what the worker committed could not be read twice, so it may have brought the work.
  if (ledger.causes.get(record.itemId) === "unread" && record.worker.kind === "agent")
    return `Lervo could not read what ${nameOf(record.worker)} committed in its last turn, so this work came up to you. Look at its branch: take what it brought with \`lervo work done ${record.itemId}\`, send it back with what is missing, hand it to another agent, or drop it.`;
  if (record.worker.kind === "agent" && nameOf(record.with) !== nameOf(record.worker))
    return `${nameOf(record.worker)} stopped without a result${wait?.ended === "timeout" ? `, after what its turn left running went past ${minutes}` : ""}. Send it back with what is missing, hand it to another agent, or drop it.`;
  if (wait?.ended === "watch")
    return "What your last turn left running has ended. Read what it says, and go on.";
  if (wait?.ended === "timeout")
    return `What your last turn left running did not end within ${minutes}. Go on, ask, or hand it over.`;
  if (record.again) return "Your last turn ended without a result. Go on, ask, or hand it over.";
  if (shown.length > 0)
    return "What you waited for has a result. Send back what is not right; what you leave is accepted when this turn ends.";
  return "This work is yours.";
}

/** Why a record waits for the owner, by the record and the cause of its last change. */
function ownerReason(record: WorkRecord, cause: WorkCause | undefined): string {
  if (record.stopped) return "the owner stopped it";
  if (record.question) return "it asks the owner";
  return cause === "unread" ? "Lervo could not read what its worker committed" : "it stopped";
}

/** One line for a record that waits for the owner. */
export function ownerLine(record: WorkRecord, cause: WorkCause | undefined): string {
  return `- ${record.itemId} "${record.title}" (${ownerReason(record, cause)})`;
}

/**
 * Each question's answer, and under it what was asked when the called session never asked it. An
 * answer first names its question when the called agent did not ask it, as work that waits for
 * another agent's question, or when there is more than one, so none is read as the answer to another.
 */
function questionLines(questions: readonly QuestionTold[], nameOf: NameOf): string[] {
  return questions.flatMap(({ itemId, title, ownQuestion, answer, asked }) => [
    ...(answer === null
      ? []
      : [
          `${MARK} Answer from ${nameOf(answer.by)}:\n${questions.length > 1 || !ownQuestion ? `To ${itemId} "${title}":\n` : ""}${answer.text.trim()}`,
        ]),
    ...(asked === null
      ? []
      : [`${MARK} ${askedHead(asked, nameOf(asked.by))}:\n${asked.text.trim()}`]),
  ]);
}

/** The call's parts as one text, and where the owner's words stand in it. */
function joined(parts: readonly OriginBlock[]): Omit<CallText, "brief"> {
  const ownerWords: OwnerWordsAt[] = [];
  let from = 0;
  for (const { text, words } of parts) {
    if (words !== undefined) ownerWords.push({ ...words, from, to: from + text.length });
    from += text.length + SEPARATOR.length;
  }
  return { text: parts.map(({ text }) => text).join(SEPARATOR), ownerWords };
}

export function workCallText(input: {
  readonly ledger: WorkLedger;
  readonly record: WorkRecord;
  readonly shown: readonly WorkRecord[];
  /** What the merge commits of the shown results landed, and the merges Git would not count. */
  readonly landed: LandedReading;
  readonly message: WorkCallMessage;
  readonly nameOf: NameOf;
  /** Where the program of a run wait the agent handed wrote, when that wait calls now. */
  readonly waitOutput?: string | null;
  /** Each `--message` kept for this record since its last call that the first words do not hold. */
  readonly messages?: readonly { readonly by: WorkParty; readonly text: string }[];
  /** Each `done --problem` reason kept for this record since its last call (pli_58e7f215). */
  readonly problems?: readonly { readonly by: WorkParty; readonly text: string }[];
  /** Each answer kept for this record since its last call that no question below holds. */
  readonly answers?: readonly { readonly by: WorkParty; readonly text: string }[];
  /** What the record asks while its question is open (pli_eb6c143a). */
  readonly question?: QuestionAsked | null;
  /** ADR-0882: the owner's words the record and its shown results come from. */
  readonly ownerWords?: readonly OriginBlock[];
  /** Each question it waited for that ended since its last call, in the order they ended. */
  readonly questions?: readonly QuestionTold[];
}): CallText {
  const { ledger, record, shown, landed, message, nameOf } = input;
  const from = message.from ?? { name: "Lervo", role: "Lervo" };
  const written = [
    `${MARK} From ${from.name} (${from.role}):\n${message.text.trim()}`,
    ...(input.messages ?? []).map(
      ({ by, text }) => `${MARK} Message from ${nameOf(by)}:\n${text.trim()}`,
    ),
    // A verdict's own reason, apart from its turn's words, which may speak of other work.
    ...(input.problems ?? []).map(
      ({ by, text }) => `${MARK} Problem found by ${nameOf(by)}:\n${text.trim()}`,
    ),
    ...(input.answers ?? []).map(
      ({ by, text }) => `${MARK} Answer from ${nameOf(by)}:\n${text.trim()}`,
    ),
    ...questionLines(input.questions ?? [], nameOf),
    ...(input.question?.words == null
      ? []
      : [`${MARK} Question from ${nameOf(input.question.by)}:\n${input.question.words.trim()}`]),
  ];
  const work = [
    `${MARK} Work ${record.itemId}: "${record.title}"`,
    `Asked by: ${nameOf(record.requester)}. Finished when: ${record.doneWhen}`,
    why(ledger, record, shown, nameOf, input.waitOutput ?? null),
  ].join("\n");
  const results = (line: (item: WorkRecord) => string): string[] =>
    shown.length === 0 ? [] : [`${MARK} Results:\n${shown.map(line).join("\n")}`];
  const whole = joined([
    ...[...written, work].map((text) => ({ text })),
    ...(input.ownerWords ?? []),
    ...results((item) => result(ledger, item, landed, nameOf)).map((text) => ({ text })),
    // Its own last line, as a transcript reads it back.
    ...(message.source === undefined
      ? []
      : [{ text: `${MARK} Sent from conversation ${message.source}.` }]),
  ]);
  const brief = [
    `${MARK} From ${from.name} (${from.role}), in brief: the whole call has ${whole.text.length} characters and does not fit beside this tool call. What was written for you, the owner's words, and what holds a result are left out. Read it with ${readWholeCall(record.itemId)} before you act on it.`,
    work,
    ...results((item) => briefResult(item, nameOf)),
  ].join(SEPARATOR);
  return { ...whole, brief };
}
