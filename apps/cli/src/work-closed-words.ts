// What was said on the open work of a conversation before it closed (ADR-0879). The work goes on
// with the same agents in the conversation above, but a session's transcript cannot be read once its
// worktree is gone, and Lervo's own move says nothing. So the close keeps the words of each record's
// last change with the record, before anything is removed, and the calls that follow read them here.
import { type WorkAgent, type WorkLedger, type WorkRecord } from "@lervo/repository-knowledge";

import { conversationOf, type HostedLaunchRecord } from "./hosted-launch-records.js";
import type { ReadSessionTranscript } from "./room-session-transcript.js";
import { addressedBy } from "./room-turn.js";
import { callWordsReader } from "./work-call-words.js";
import type { KeptWords } from "./work-move-words.js";
import { keepWorkWords, readWorkWords, type WorkExchange } from "./work-words-store.js";
import type { TeamAgent } from "./workspace-participants.js";

/** Kept in place of words no transcript gave, so a reader is told and not left without them. */
const WORDS_NOT_READ = "Lervo could not read what was said here before the conversation closed.";

/** What a close reads the words from, and where it keeps them. */
export interface ClosedWordsSources {
  /** The closing conversation's title. */
  readonly title: string;
  readonly launches: readonly HostedLaunchRecord[];
  readonly team: readonly Pick<TeamAgent, "agentId" | "displayName">[];
  readonly transcript: ReadSessionTranscript;
  readonly directory: string;
}

/** The launch of the agent's session that ran at `at`: its newest one begun by then. */
function sessionAt(
  launches: readonly HostedLaunchRecord[],
  by: WorkAgent,
  at: string,
): HostedLaunchRecord | undefined {
  const own = launches.filter(
    (launch) => launch.agentId === by.agentId && conversationOf(launch) === by.workspaceId,
  );
  return own.findLast(({ preparedAt }) => Date.parse(preparedAt) <= Date.parse(at)) ?? own.at(-1);
}

/**
 * Keeps with each of `records` the words of the turn that changed it last, at the revision that
 * change left. A record kept so already is left, since a close tried again finds no transcript.
 */
export async function keepClosedWords(
  ledger: WorkLedger,
  records: readonly WorkRecord[],
  { title, launches, team, transcript, directory }: ClosedWordsSources,
): Promise<void> {
  const readBack = callWordsReader(transcript);
  for (const { itemId, revision, createdAt } of records) {
    const by = ledger.causedBy.get(itemId);
    if (by?.kind !== "agent") continue;
    const at = ledger.changedAt.get(itemId) ?? createdAt;
    const launch = sessionAt(launches, by, at);
    if (launch === undefined) continue;
    const same = (await readWorkWords(itemId, directory)).filter(
      (exchange) => exchange.revision === revision && exchange.by.agentId === by.agentId,
    );
    if (same.some(({ closed }) => closed !== undefined)) continue;
    const turn = same.find(
      ({ reason, answer, question }) => reason !== true && answer !== true && question !== true,
    );
    const text =
      turn?.text ??
      (await readBack(launch.sessionId, at, addressedBy(team, by.agentId))) ??
      WORDS_NOT_READ;
    await keepWorkWords(
      [itemId],
      () => ({
        revision,
        cause: ledger.causes.get(itemId) ?? null,
        by: { agentId: by.agentId, workspaceId: by.workspaceId },
        at,
        text,
        closed: { title, branch: launch.branch },
      }),
      directory,
    );
  }
}

const authorOf = ({ by }: WorkExchange): WorkAgent => ({
  kind: "agent",
  agentId: by.agentId,
  workspaceId: by.workspaceId,
});

/**
 * The words the record's call carries while nothing but Lervo's moves from parties that are gone
 * came after them; null once anyone changed the record since, or when none were kept.
 */
export function wordsBeforeClose(
  ledger: WorkLedger,
  { itemId, revision }: WorkRecord,
  exchanges: readonly WorkExchange[],
): KeptWords | null {
  const acted = ledger.actedRevision.get(itemId);
  if (acted === revision) return null;
  const last = exchanges.findLast(({ closed }) => closed !== undefined);
  // Closed twice in a row, the words stay at the revision they were first kept at.
  if (last === undefined || last.revision !== acted) return null;
  return { by: authorOf(last), text: last.text };
}

/** A question as it was asked, with the conversation it was asked in, which closed since. */
export interface AskedBeforeClose {
  readonly itemId: string;
  readonly title: string;
  readonly by: WorkAgent;
  readonly text: string;
  readonly closed: NonNullable<WorkExchange["closed"]>;
}

/**
 * The question as its words were kept when its conversation closed; null when that never was, when
 * its asker wrote on the record since, which its session above then knows, or when an earlier
 * answer on the same record was to them.
 */
export function askedIn(
  { itemId, title, revision }: WorkRecord,
  exchanges: readonly WorkExchange[],
): AskedBeforeClose | null {
  const last = exchanges.findLast(({ closed }) => closed !== undefined);
  if (last?.closed === undefined) return null;
  const over = exchanges.some(
    (later) =>
      later.revision > last.revision &&
      (later.answer === true
        ? later.revision < revision
        : later.reason !== true && later.by.agentId === last.by.agentId),
  );
  if (over) return null;
  return { itemId, title, by: authorOf(last), text: last.text, closed: last.closed };
}

/** Who asked, which question, and where: the closed conversation and the branch it worked on. */
export function askedHead({ itemId, title, by, closed }: AskedBeforeClose, name: string): string {
  return `${name} asked ${itemId} "${title}" in conversation ${by.workspaceId} ("${closed.title}", branch ${closed.branch}), which has closed`;
}
