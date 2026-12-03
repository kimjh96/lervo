// What `lervo work` says (ADR-0700): why a change was refused and what can be done instead, and an
// agent's own records.
import type {
  WorkAgent,
  WorkParty,
  WorkRecord,
  WorkRefusalCode,
} from "@lervo/repository-knowledge";

import type { WorkAction } from "./work-command-arguments.js";
import { moveHint, ownerHint, waitHint, type OwnWork } from "./work-own-records.js";

const REFUSALS: Readonly<Record<WorkRefusalCode, string>> = {
  work_unknown: "No such work is recorded here. `lervo work list` shows yours.",
  work_ended: "This work has already ended. Assign new work instead.",
  work_not_yours: "It is not your move on this work.",
  work_not_above: "You can ask only those who asked for this work, or the owner.",
  work_upward:
    "This agent stands above you on this work, so you cannot assign to it. Ask it: `lervo work ask`.",
  work_circle: "The work would wait for itself.",
  work_waits: "Other work under this one is still open. Wait for it, or drop it.",
  work_not_approved:
    "A review is still open, or its reviewer has not approved exactly this commit.",
  work_result_unapproved:
    "Work under this one brought a result that its own review has not approved for its commit, or for a commit its merge landed. Wait for that review, or drop that work.",
  work_worker_gone: "This agent is gone. Assign the work to another agent.",
  work_same_worker: "This agent already has the work.",
  work_parent_not_yours:
    "New work goes only under a record you work on, or one under it. Leave out --parent to give it as work of its own.",
  work_open_elsewhere:
    "The same work is already open under another parent, so nothing was changed. Drop that record with `lervo work drop` and assign again.",
  work_own_review: "Nobody reviews its own work. Assign the review to another agent.",
  work_stopped: "The owner stopped this work, so nobody else can take it over.",
  work_stopped_gone:
    "The owner stopped this work, and its agent is gone. Drop it and assign it anew.",
  work_you_are_stopped:
    "The owner stopped you here. Your commands work again once the owner writes.",
  work_verdict_needed: "A review ends with its verdict: add --approve or --problem.",
  work_take_has_no_verdict:
    "You hold this result: `lervo work done <item-id>` alone takes it. Send it back with `lervo work return <item-id>`.",
};

export function refusalText(code: WorkRefusalCode, involves: readonly string[]): string {
  const text = REFUSALS[code];
  return involves.length === 0 ? text : `${text} (${involves.join(", ")})`;
}

const who = (party: WorkParty): string => (party.kind === "owner" ? "the owner" : party.agentId);

/** One line for a record. */
export function workLine(record: WorkRecord, what: string): string {
  return `- ${record.itemId} "${record.title}": ${what}`;
}

/** The agent's own records, or that it has none. */
export function ownWorkText(own: OwnWork, agent: WorkAgent): string {
  const parts = [
    ["Your move:", own.move.map((record) => workLine(record, moveHint(record)))],
    ["Waiting:", own.waits.map((record) => workLine(record, waitHint(record, agent, own)))],
    ["Waiting for the owner:", own.forOwner.map((record) => workLine(record, ownerHint(record)))],
    ["Given to others:", own.given.map((record) => workLine(record, `with ${who(record.with)}`))],
  ] as const;
  const shown = parts.filter(([, lines]) => lines.length > 0);
  return shown.length === 0
    ? "You have no open work here.\n"
    : `${shown.map(([title, lines]) => [title, ...lines].join("\n")).join("\n")}\n`;
}

const SAID: Readonly<Record<WorkAction, string>> = {
  assign: "Assigned",
  done: "Recorded the result of",
  ask: "Asked about",
  return: "Gave back",
  drop: "Dropped",
};

/** What a change said, as text: a question for the owner names how work waits for its answer. */
export function changedText(input: {
  readonly action: WorkAction;
  readonly record: WorkRecord;
  readonly changed: boolean;
  /** A requester's `done` took the worker's result. */
  readonly accepted: boolean;
  /** The record is a question for the owner (pli_98646d07). */
  readonly question: boolean;
}): string {
  const { action, record } = input;
  const named = `${record.itemId} "${record.title}"`;
  if (!input.changed) return `${named} is already open; no second one was made.\n`;
  if (action === "ask" && input.question)
    return `Asked the owner ${named}. Assign work that waits for the answer with --after ${record.itemId}.\n`;
  return `${input.accepted ? "Accepted the result of" : SAID[action]} ${named}.\n`;
}
