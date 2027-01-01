// What `lervo work` says (ADR-0700): what a change did, why a change was refused and what can be
// done instead, and an agent's own records.
import { messageText } from "@lervo/message-catalog";
import {
  MAXIMUM_NEXT_STEPS,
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
  party.kind === "agent"
    ? messageText("work.agentPlace", { agentId: party.agentId, workspaceId: party.workspaceId })
    : partyName(party);

/** Where rule 2 sent the record, why, and what keeps the next one with its worker. */
function upText(action: ChangeAction, record: WorkRecord, to: WorkParty): string {
  const values = {
    itemId: record.itemId,
    title: record.title,
    receiver: where(to),
    worker: where(record.worker),
  };
  return action === "return"
    ? `${messageText("work.sentUp.return", { ...values, times: SEND_BACKS_WITHOUT_A_COMMIT })}\n`
    : `${messageText("work.sentUp.handOver", values)}\n`;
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
  const shown = { itemId: record.itemId, title: record.title };
  if (!changed) return `${messageText("work.alreadyOpen", shown)}\n`;
  if (action === "ask" && input.question && record.revision > 1)
    return `${messageText("work.questionUpdated", shown)}\n`;
  if (action === "ask" && input.question) return `${messageText("work.ownerAsked", shown)}\n`;
  const forOwner = input.forOwner === true ? "yes" : "no";
  return `${messageText(`work.changed.${input.accepted ? "accepted" : action}`, { ...shown, forOwner })}\n`;
}

export function refusalText(code: WorkRefusalCode, involves: readonly string[]): string {
  const text = messageText(`workRefusal.${code}`, { maximumNextSteps: MAXIMUM_NEXT_STEPS });
  return involves.length === 0 ? text : `${text} (${involves.join(", ")})`;
}

const who = (party: WorkParty): string => partyName(party);

/** Where refused work stands now, so its caller stops instead of asking again (pli_5e788ca3). */
export function standsText(record: WorkRecord): string {
  const { worker, result } = record;
  const state =
    result === null
      ? sameParty(record.with, worker)
        ? "withWorker"
        : "worked"
      : result.commit === null
        ? "result"
        : "resultAtCommit";
  return messageText("work.stands", {
    holder: who(record.with),
    worker: who(worker),
    state,
    commit: result?.commit ?? "",
  });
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
      messageText("work.list.yourMove"),
      own.move.map((record) => workLine(record, moveHint(record, answers, questions, problems))),
    ],
    [
      messageText("work.list.waiting"),
      own.waits.map((record) =>
        workLine(record, wentUpHint(record, agent, waitHint(record, agent, own))),
      ),
    ],
    [
      messageText("work.list.waitingForOwner"),
      own.forOwner.map((record) => workLine(record, wentUpHint(record, agent, ownerHint(record)))),
    ],
    [
      messageText("work.list.given"),
      own.given.map((record) =>
        workLine(record, messageText("work.list.with", { party: who(record.with) })),
      ),
    ],
    [
      messageText("work.list.ownerHeld"),
      own.ownerHeld.map((record) => workLine(record, ownerHint(record, questions))),
    ],
  ] as const;
  const shown = parts.filter(([, lines]) => lines.length > 0);
  return shown.length === 0
    ? `${messageText("work.list.none")}\n`
    : `${shown.map(([title, lines]) => [title, ...lines].join("\n")).join("\n")}\n`;
}
