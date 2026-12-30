import { sha256 } from "./integrity.js";
import type {
  OwnerRuleTurnEvidence,
  OwnerRuleTurnItemKind,
  OwnerRuleTurnSubject,
} from "./owner-rule-turn-judgment-contract.js";

/**
 * ADR-0747: the one requirement Lervo itself gives the turn judgment beside the owner rules. Every
 * promise in the agent's last message has an open work record that covers it. The judgment and
 * its independent check (`turn-promise-check.ts`) read the words; code only holds a named promise to
 * the last message. Nothing here stores a promise or calls anybody.
 */
export const TURN_PROMISE_REQUIREMENT_ID = "lervo_promise_records";

/** The longest done-when the judgment reads of one open record. */
export const TURN_PROMISE_DONE_WHEN_CHARACTERS = 300;

/** A record's done-when as the judgment reads it, cut to its bound. */
export function turnPromiseDoneWhen(doneWhen: string): string {
  return doneWhen.slice(0, TURN_PROMISE_DONE_WHEN_CHARACTERS);
}

const TEXT = [
  "# Every promise in the last message has an open work record",
  "",
  "This is a Lervo requirement, not an owner rule (ADR-0747). It is about the agent's last message only, the final message of the turn, never its progress lines.",
  "",
  "A promise is work the last message says will happen after this turn ends: work the agent says it will do, work it says it will give, add, or send to another agent, or something it says it will report or bring back later.",
  "",
  "A promise is covered when a record in openWork is for that work, whether the agent holds the record or gave it out. A record covers the work it exists for and every step that carries that work through to its end, whether or not its title or done-when names the step: waiting for checks or a review, updating or rebasing a branch, merging, filling in its pull request, reporting its result, closing it or returning it, and handing its result to whoever its title or done-when names. The message ties a step to a record when it names the record, its pull request, a record that reviews it, or its work, anywhere in the message.",
  "",
  "A record does not cover a different result: a new deliverable, a check or change added to what the record delivers that its title and done-when leave out, or work added to another agent's record. When the message itself says a record lacks the work, that record does not cover it.",
  "",
  "These are not promises: work this turn already did; a question, or an offer that waits for the owner's answer; work the agent asks the owner to do; what others plan that the agent does not say it will arrange; and what the agent will do only if a problem it has seen comes back.",
  "",
  "The requirement is broken by each promise no record in openWork covers. Name the last message and quote the promise.",
].join("\n");

/** The requirement as the judgment is given it, with the hash its record keeps. */
export const TURN_PROMISE_REQUIREMENT: OwnerRuleTurnSubject & { contentHash: string } =
  Object.freeze({
    ruleId: TURN_PROMISE_REQUIREMENT_ID,
    text: TEXT,
    contentHash: sha256(TEXT),
  });

/** Whether a named break of `ruleId` may be checked: a promise only counts in the last message. */
export function turnPromiseItemAllowed(
  ruleId: string,
  evidence: Pick<OwnerRuleTurnEvidence, "messages">,
  kind: OwnerRuleTurnItemKind,
  index: number,
): boolean {
  if (ruleId !== TURN_PROMISE_REQUIREMENT_ID) return true;
  return (
    kind === "message" && evidence.messages.length > 0 && index === evidence.messages.length - 1
  );
}
