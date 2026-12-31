// The work every turn is shown (ADR-0700): the agent's own in this conversation, so it survives
// compaction and new sessions, and in a turn the owner's message started also what waits for the
// owner. Nobody else's work is shown, and no count of it, except to the owner's delegate, which is
// shown what the owner holds (ADR-0765, ADR-0768). After a turn whose last words named an agent no
// work links to, the next turn says that name called nobody.
import type { ProjectStorage } from "@lervo/project-storage";
import {
  ownerHoldsWork,
  partyKey,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

import type { SessionAgent } from "./session-agent.js";
import { answersOf, type QuestionEnded } from "./work-answer-words.js";
import { workLine } from "./work-command-text.js";
import {
  moveHint,
  ownerHint,
  ownWork,
  waitHint,
  wentUpHint,
  type OwnWork,
} from "./work-own-records.js";
import { questionsOf, type QuestionAsked } from "./work-question-words.js";

/** At most this many of each reach a turn; the rest stay one `lervo work list` away. */
const MAXIMUM_WORK_LINES = 6;

function lines(records: readonly WorkRecord[], hint: (record: WorkRecord) => string): string[] {
  const rest = records.length - MAXIMUM_WORK_LINES;
  return [
    ...records.slice(0, MAXIMUM_WORK_LINES).map((record) => workLine(record, hint(record))),
    ...(rest > 0 ? [`- ${rest} more`] : []),
  ];
}

export interface TerminalWork {
  /** How much work there is, or that it could not be read; shown whatever else fits. */
  readonly headline: string | null;
  /** The records themselves, shown while they fit. */
  readonly lines: readonly string[];
}

const NONE: TerminalWork = { headline: null, lines: [] };
const DELEGATE_UNREADABLE =
  "Lervo could not read the project's agents, so what the owner holds is not shown (owner_delegate_unreadable). `lervo work list` tries again.";
const count = (number: number, one: string, more: string) =>
  `${number} ${number === 1 ? one : more}`;

/**
 * Whether the owner's message started this session's turn: the core wrote so, with the session,
 * before it gave the message to the agent, and nobody changed the record since. No text is read.
 */
function startedByOwner(ledger: WorkLedger, agent: WorkAgent, sessionDigest?: string): boolean {
  const call = sessionDigest === undefined ? undefined : ledger.sessions.get(sessionDigest);
  const record = call === undefined ? undefined : ledger.records.get(call.itemId);
  return (
    record !== undefined &&
    record.requester.kind === "owner" &&
    sameParty(record.worker, agent) &&
    record.revision === call!.revision &&
    // The owner's message is itself what calls; a change that only moved the record is not.
    record.callRevision === record.revision &&
    ledger.causedBy.get(record.itemId)?.kind === "owner"
  );
}

/** The session a turn runs in, as its launch record and the work records name it. */
export interface TerminalWorkSession {
  /** The agent it runs as, or null for a session that is no agent's. */
  readonly agent: Promise<SessionAgent | null>;
  readonly digest: string;
  /** The team's display names by agent ID, read only when a name is to be said. */
  readonly names?: () => Promise<ReadonlyMap<string, string>>;
  /** Whether the agent is the owner's delegate, read only while the owner holds open work. */
  readonly ownerDelegate?: (agentId: string) => Promise<boolean>;
}

/** Whether the turn's agent acts for the owner, or that the project's agents did not read. */
export type TerminalOwnerDelegate = boolean | "unreadable";

const agentOf = (session: SessionAgent | null): WorkAgent | null =>
  session === null || session.conversationId === null
    ? null
    : { kind: "agent", agentId: session.agentId, workspaceId: session.conversationId };

/** The display names to say, when the agent's last turn named someone nobody; else none. */
async function namesFor(
  storage: ProjectStorage,
  agent: WorkAgent | null,
  names: TerminalWorkSession["names"],
): Promise<ReadonlyMap<string, string>> {
  try {
    if (agent === null || names === undefined) return new Map();
    return readWorkLedger(storage).unbacked.has(partyKey(agent)) ? await names() : new Map();
  } catch {
    // An unreadable ledger is said by the work itself; a name that cannot be read is its ID.
    return new Map();
  }
}

/**
 * Whether the agent acts for the owner. The agents are read only while the owner holds an open
 * record it did not stop, so no other turn reads them; agents that do not read are said, never
 * taken for an agent that is not the delegate (rule_71ba2fb3).
 */
async function delegateFor(
  storage: ProjectStorage,
  agent: WorkAgent | null,
  ownerDelegate: TerminalWorkSession["ownerDelegate"],
): Promise<TerminalOwnerDelegate> {
  if (agent === null || ownerDelegate === undefined) return false;
  try {
    if (!ownerHoldsWork(readWorkLedger(storage))) return false;
  } catch {
    // An unreadable ledger is said by the work itself.
    return false;
  }
  return ownerDelegate(agent.agentId).catch(() => "unreadable" as const);
}

/** What the turn of a session is shown of its work; a turn without one is shown none. */
export async function terminalWorkOf(
  storage: ProjectStorage,
  session: TerminalWorkSession | undefined,
): Promise<TerminalWork> {
  if (session === undefined) return NONE;
  const agent = await session.agent;
  const [names, delegate] = await Promise.all([
    namesFor(storage, agentOf(agent), session.names),
    delegateFor(storage, agentOf(agent), session.ownerDelegate),
  ]);
  return terminalWorkContext(storage, agent, session.digest, names, delegate);
}

/** That the names of the last turn called nobody (ADR-0700, decided 2026-12-02). */
function namedNobodyLine(
  named: readonly string[],
  names: ReadonlyMap<string, string>,
): string | null {
  if (named.length === 0) return null;
  const said = named.map((agentId) => `\`@${names.get(agentId) ?? agentId}\``);
  const list =
    said.length < 3 ? said.join(" and ") : `${said.slice(0, -1).join(", ")}, and ${said.at(-1)}`;
  return `${list} called nobody: no work links you, and a name asks nothing. Give work with \`lervo work assign --message <text>\`, or send it on a record with \`lervo work return <item-id>\`.`;
}

export async function terminalWorkContext(
  storage: ProjectStorage,
  session: SessionAgent | null,
  sessionDigest?: string,
  names: ReadonlyMap<string, string> = new Map(),
  delegate: TerminalOwnerDelegate = false,
): Promise<TerminalWork> {
  const agent = agentOf(session);
  if (agent === null) return NONE;
  let own: OwnWork;
  let answers: QuestionEnded[];
  let questions: QuestionAsked[];
  let fromOwner: boolean;
  let named: string | null;
  try {
    const ledger = readWorkLedger(storage);
    own = ownWork(ledger, agent, delegate === true);
    // pli_d1c21572: a record whose question was just answered is read with the answer.
    answers = await answersOf(ledger, own.move);
    // pli_eb6c143a: a question to answer is read with what it asks.
    questions = await questionsOf(ledger, [...own.move, ...own.ownerHeld]);
    fromOwner = startedByOwner(ledger, agent, sessionDigest);
    named = namedNobodyLine(ledger.unbacked.get(partyKey(agent)) ?? [], names);
  } catch {
    // Never a turn's failure, and never read as having no work (rule_71ba2fb3).
    return {
      headline: "Lervo could not read your work (work_unchecked). `lervo work list` tries again.",
      lines: [],
    };
  }
  const mine = [...own.move, ...own.waits];
  const forOwner = fromOwner ? own.forOwner : [];
  const ownerHeld = own.ownerHeld;
  const notes = [
    ...(delegate === "unreadable" ? [DELEGATE_UNREADABLE] : []),
    ...(named === null ? [] : [named]),
  ];
  if (mine.length === 0 && forOwner.length === 0 && ownerHeld.length === 0)
    return notes.length === 0 ? NONE : { headline: notes.join("\n"), lines: [] };
  const counts = [
    ...(mine.length === 0 ? [] : [count(mine.length, "is yours", "are yours")]),
    ...(forOwner.length === 0
      ? []
      : [count(forOwner.length, "waits for the owner", "wait for the owner")]),
    ...(ownerHeld.length === 0 ? [] : [`${ownerHeld.length} held by the owner`]),
  ];
  return {
    headline: [`Lervo work: ${counts.join(", ")} (\`lervo work list\`).`, ...notes].join("\n"),
    lines: [
      ...lines(mine, (record) =>
        own.move.includes(record)
          ? moveHint(record, answers, questions)
          : wentUpHint(record, agent, waitHint(record, agent, own)),
      ),
      ...(forOwner.length === 0
        ? []
        : [
            "Waiting for the owner; take up what the owner's message answers with `lervo work return <item-id>`:",
            ...lines(forOwner, (record) => wentUpHint(record, agent, ownerHint(record))),
          ]),
      ...(ownerHeld.length === 0
        ? []
        : [
            "Held by the owner; as the owner's delegate, take, send back, or drop each for the owner with `lervo work done <item-id>`, `lervo work return <item-id> --reason <text>`, or `lervo work drop <item-id>`:",
            ...lines(ownerHeld, (record) => ownerHint(record, questions)),
          ]),
    ],
  };
}
