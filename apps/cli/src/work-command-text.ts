// What `lervo work` says (ADR-0700): what a change did, why a change was refused and what can be
// done instead, and an agent's own records.
import {
  partyName,
  sameParty,
  SEND_BACKS_WITHOUT_A_COMMIT,
  type WorkAgent,
  type WorkHold,
  type WorkLedgerEvent,
  type WorkParty,
  type WorkRecord,
  type WorkRefusalCode,
} from "@lervo/repository-knowledge";

import type { QuestionEnded } from "./work-answer-words.js";
import type { WorkAction } from "./work-command-arguments.js";
import { heldTargetText } from "./work-held-target.js";
import { moveHint, ownerHint, waitHint, wentUpHint, type OwnWork } from "./work-own-records.js";
import type { ProblemStanding } from "./work-problem-reason.js";
import type { QuestionAsked } from "./work-question-words.js";
import { workRoleChecksText } from "./work-role-check-text.js";
import type { WorkRoleChecks } from "./work-role-checks.js";

/** The actions that answer with a changed record; `installed` and `tested` answer with their run. */
type ChangeAction = Exclude<WorkAction, "installed" | "tested">;

const SAID: Readonly<Record<ChangeAction, string>> = {
  assign: "Assigned",
  done: "Recorded the result of",
  ask: "Asked about",
  return: "Gave back",
  drop: "Dropped",
  next: "Named next steps for",
  wait: "Handed a wait for",
};

/** One `--json` answer, with what a text caller reads on stderr as its `warnings`. */
export function answerJson(body: object, warnings: readonly string[]): string {
  const said = warnings.length === 0 ? {} : { warnings };
  return `${JSON.stringify({ schemaVersion: 1, ...body, ...said }, null, 2)}\n`;
}

/**
 * Whom the change sent the record one step up to by rule 2, or null. A second send-back or hand-over
 * with nothing new goes up instead of to the worker; read as "Gave back", the sender thinks its
 * worker has it (pli_dc3a7f4a).
 */
export function movedUpTo(events: readonly WorkLedgerEvent[], itemId: string): WorkParty | null {
  const up = events.filter(
    (event) =>
      event.type === "plan.work.changed" &&
      event.payload.cause === "up" &&
      event.payload.record.itemId === itemId,
  );
  const last = up.at(-1);
  return last?.type === "plan.work.changed" ? last.payload.record.with : null;
}

const where = (party: WorkParty): string =>
  party.kind === "agent" ? `${party.agentId} in ${party.workspaceId}` : partyName(party);

/** Where rule 2 sent the record, why, and what keeps the next one with its worker. */
function upText(action: ChangeAction, record: WorkRecord, to: WorkParty): string {
  const sent = `Sent ${record.itemId} "${record.title}" one step up to ${where(to)}, not to ${where(record.worker)}`;
  if (action === "return")
    return `${sent}: it was sent back before, and this send-back names no new commit (rule 2). A new result without a commit goes back to the worker ${SEND_BACKS_WITHOUT_A_COMMIT} times for each sender; beyond that, only a send-back that names the worker's new fix with --commit does.\n`;
  return `${sent}: it was handed over before, and nothing new came since (rule 2).\n`;
}

/** What a change says: its record as JSON, or one line as text. */
export function changeAnswer(input: {
  json: boolean;
  action: ChangeAction;
  changed: boolean;
  record: WorkRecord;
  /** The requester took the worker's result with `done`. */
  accepted: boolean;
  /** The record is a question for the owner, which work can wait for (pli_98646d07). */
  question: boolean;
  /** Why the change's memory was not kept; text callers are told on stderr instead. */
  memoryMiss: string | null;
  /** Whom rule 2 sent the record up to instead of its worker, from `movedUpTo`. */
  movedUpTo: WorkParty | null;
  /** The hold of the agent the record is now with, from `heldTarget` (pli_c052de13). */
  heldTarget: WorkHold | null;
  /** The caller changed the record for the owner, from the ledger's `forOwner` (ADR-0765). */
  forOwner?: boolean;
  /** ADR-0846: the checks of the worker's role a `done` judged, or null when it judged none. */
  roleChecks?: WorkRoleChecks | null;
  warnings: readonly string[];
}): string {
  const said = changeLine(input);
  if (input.json) return said;
  const held = input.heldTarget === null ? "" : heldTargetText(input.heldTarget);
  const checks = input.roleChecks == null ? "" : workRoleChecksText(input.roleChecks);
  return `${said}${held}${checks}`;
}

function changeLine(input: Parameters<typeof changeAnswer>[0]): string {
  const { action, changed, record, memoryMiss } = input;
  if (input.json) {
    const memory = memoryMiss === null ? {} : { memory: { kept: false, reason: memoryMiss } };
    const up = input.movedUpTo === null ? {} : { movedUpTo: input.movedUpTo };
    const held = input.heldTarget === null ? {} : { heldTarget: input.heldTarget };
    const owner = input.forOwner === true ? { forOwner: true } : {};
    const checks = input.roleChecks == null ? {} : { roleChecks: input.roleChecks };
    return answerJson(
      { action, changed, record, ...up, ...held, ...owner, ...memory, ...checks },
      input.warnings,
    );
  }
  if (input.movedUpTo !== null) return upText(action, record, input.movedUpTo);
  if (!changed)
    return `${record.itemId} "${record.title}" is already open; no second one was made.\n`;
  if (action === "ask" && input.question && record.revision > 1)
    return `Updated the open question ${record.itemId} "${record.title}"; no second one was made.\n`;
  if (action === "ask" && input.question)
    return `Asked the owner ${record.itemId} "${record.title}". Assign work that waits for the answer with --after ${record.itemId}.\n`;
  const said = input.accepted ? "Accepted the result of" : SAID[action];
  const owner = input.forOwner === true ? " for the owner" : "";
  return `${said} ${record.itemId} "${record.title}"${owner}.\n`;
}

const REFUSALS: Readonly<Record<WorkRefusalCode, string>> = {
  work_unknown: "No such work is recorded here. `lervo work list` shows yours.",
  work_ended: "This work has already ended. Assign new work instead.",
  work_not_yours: "It is not your move on this work.",
  work_not_above: "You can ask only those who asked for this work, or the owner.",
  work_upward:
    "This agent stands above you on this work, so you cannot assign to it. Ask it: `lervo work ask --question <text>`.",
  work_circle: "The work would wait for itself.",
  work_waits: "Other work under this one is still open. Wait for it, or drop it.",
  work_not_approved:
    "A review is still open, or its reviewer has not approved exactly this commit.",
  work_result_unapproved:
    "Work under this one brought a result that its own review has not approved for its commit, or for a commit its merge landed. Wait for that review, or drop that work.",
  work_worker_gone: "This agent is gone. Assign the work to another agent.",
  work_same_worker: "This agent already has the work.",
  work_with_owner:
    "Your earlier move sent this work up to the owner, and nothing new came since. Only the owner or the owner's delegate moves it on now.",
  work_parent_not_yours:
    "New work goes only under a record you work on, or one under it. Leave out --parent to give it as work of its own.",
  work_open_elsewhere:
    "The same work is already open under another parent, so nothing was changed. Drop that record with `lervo work drop <item-id>` and assign again.",
  work_open_other_origin:
    "The same work is already open and names another of the owner's messages, or none, so nothing was changed. Drop that record with `lervo work drop <item-id>` and assign again.",
  work_own_review: "Nobody reviews its own work. Assign the review to another agent.",
  work_stopped: "The owner stopped this work, so nobody else can take it over.",
  work_stopped_gone:
    "The owner stopped this work, and its agent is gone. Drop it and assign it anew.",
  work_you_are_stopped:
    "The owner stopped you here. Your commands work again once the owner writes.",
  work_verdict_needed: "A review ends with its verdict: add --approve, or --problem <reason>.",
  work_take_has_no_verdict:
    "You hold this result: `lervo work done <item-id>` alone takes it. Send it back with `lervo work return <item-id> --reason <text>`.",
  work_take_off_main:
    "This result names no commit, so taking it names the commit its review approved, and only once the project's main branch holds that commit. Merge it, fetch, and run the same command again.",
  work_lift_off_main:
    "Your review closed with your problem, so you approve here only a commit the project's main branch holds: name it with --approve --commit <sha> once it is merged and fetched. Nothing was changed.",
  work_next_too_many: "Name at most 16 next steps at once; nothing was changed.",
  work_next_not_yours:
    "A next step is a record that brings you back: open work you hold, or work you gave out whose result comes back to you. Record a step of your own with `lervo work assign --to <your agent ID> --title <text> --done-when <text> --from <message-id>|none [--after <item-id>]`; nothing was changed.",
};

export function refusalText(code: WorkRefusalCode, involves: readonly string[]): string {
  const text = REFUSALS[code];
  return involves.length === 0 ? text : `${text} (${involves.join(", ")})`;
}

const who = (party: WorkParty): string => partyName(party);

/** Where refused work stands now, so its caller stops instead of asking again (pli_5e788ca3). */
export function standsText(record: WorkRecord): string {
  const { worker, result } = record;
  const works = sameParty(record.with, worker) ? "" : ` ${who(worker)} works on it.`;
  const given =
    result === null
      ? ""
      : ` ${who(worker)} gave its result${result.commit === null ? "" : ` at ${result.commit}`}.`;
  return `It is with ${who(record.with)} now.${given === "" ? works : given}`;
}

/** One line for a record. */
export function workLine(record: WorkRecord, what: string): string {
  return `- ${record.itemId} "${record.title}": ${what}`;
}

/** The agent's own records, or that it has none. */
export function ownWorkText(
  own: OwnWork,
  agent: WorkAgent,
  answers: readonly QuestionEnded[] = [],
  questions: readonly QuestionAsked[] = [],
  problems: readonly ProblemStanding[] = [],
): string {
  const parts = [
    [
      "Your move:",
      own.move.map((record) => workLine(record, moveHint(record, answers, questions, problems))),
    ],
    [
      "Waiting:",
      own.waits.map((record) =>
        workLine(record, wentUpHint(record, agent, waitHint(record, agent, own))),
      ),
    ],
    [
      "Waiting for the owner:",
      own.forOwner.map((record) => workLine(record, wentUpHint(record, agent, ownerHint(record)))),
    ],
    ["Given to others:", own.given.map((record) => workLine(record, `with ${who(record.with)}`))],
    [
      "Held by the owner, yours to act on for the owner:",
      own.ownerHeld.map((record) => workLine(record, ownerHint(record, questions))),
    ],
  ] as const;
  const shown = parts.filter(([, lines]) => lines.length > 0);
  return shown.length === 0
    ? "You have no open work here.\n"
    : `${shown.map(([title, lines]) => [title, ...lines].join("\n")).join("\n")}\n`;
}
