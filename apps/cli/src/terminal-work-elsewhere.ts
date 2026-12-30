// pli_98646d07: the lines that tell a session of a change to its agent's other records, wherever
// that agent works now. The records say what changed; the only words are an answer's, which its
// answerer kept with the answer (pli_d1c21572).
import { answerText } from "./work-answer-words.js";
import {
  partyName,
  type WorkAgent,
  type WorkElsewhere,
  type WorkElsewhereChange,
  type WorkParty,
  type WorkRecord,
} from "@lervo/repository-knowledge";

/** The most records one tool call names; the rest are counted. */
const MAXIMUM_LINES = 6;

export const who = (party: WorkParty): string => partyName(party);

/** Who made a change, and that it was for the owner when it was (ADR-0765). */
export const actor = (by: WorkParty, forOwner = false): string =>
  forOwner ? `${who(by)}, for the owner,` : who(by);

/** What a change left the agent to do, as the turn's own line and these lines say it. */
export const became = {
  dropped: (by: WorkParty, forOwner?: boolean) =>
    `${actor(by, forOwner)} dropped it; stop working on it.`,
  aside: (by: WorkParty, forOwner?: boolean) =>
    `${actor(by, forOwner)} put it aside; stop working on it until it comes back.`,
  stopped: () => "the owner stopped it; start nothing more for it.",
  waits: () => "it waits for you there; Lervo starts it there.",
  finished: (by: WorkParty) =>
    `you gave its result from ${by.kind === "agent" ? by.workspaceId : "another session"}; stop working on it.`,
  answered: (by: WorkParty) => `${who(by)} answered your question`,
  handed: (by: WorkParty, forOwner: boolean | undefined, worker: WorkParty) =>
    `${actor(by, forOwner)} handed it to ${who(worker)}; leave it to them.`,
} as const satisfies Record<
  WorkElsewhereChange,
  (by: WorkParty, forOwner: boolean | undefined, worker: WorkParty) => string
>;

/** The conversation the change concerns: where the record waits, or where its worker works. */
function whereOf({ record, change }: WorkElsewhere): string {
  return change === "waits" && record.with.kind === "agent"
    ? record.with.workspaceId
    : record.worker.workspaceId;
}

function line(item: WorkElsewhere, agent: WorkAgent, words: AnswerWords): string {
  const record: WorkRecord = item.record;
  const where = whereOf(item);
  const place = where === agent.workspaceId ? "" : ` (in ${where})`;
  const what = became[item.change](item.by, item.forOwner, record.worker);
  const said =
    item.change === "answered" ? answerText(what, words.get(record.itemId) ?? null) : what;
  return `- ${record.itemId} "${record.title}"${place}: ${said}`;
}

/** The answers kept with answered records, by record (pli_d1c21572). */
export type AnswerWords = ReadonlyMap<string, string | null>;

/** The lines for a session, newest last, or null when nothing changed. */
export function workElsewhereText(
  changes: readonly WorkElsewhere[],
  agent: WorkAgent,
  words: AnswerWords = new Map(),
): string | null {
  if (changes.length === 0) return null;
  const shown = changes.slice(-MAXIMUM_LINES);
  const more = changes.length - shown.length;
  return [
    "Lervo work of yours changed:",
    ...(more > 0 ? [`(${more} earlier changes are not listed.)`] : []),
    ...shown.map((item) => line(item, agent, words)),
  ].join("\n");
}
