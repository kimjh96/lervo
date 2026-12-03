// The work every turn is shown (ADR-0700): the agent's own in this conversation, so it survives
// compaction and new sessions, and in a turn the owner's message started also what waits for the
// owner. Nobody else's work is shown, and no count of it. After a turn whose last words named an
// agent no work links to, the next turn says that name called nobody.
import type { ProjectStorage } from "@lervo/project-storage";
import {
  partyKey,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

import type { SessionAgent } from "./session-agent.js";
import { workLine } from "./work-command-text.js";
import { moveHint, ownerHint, ownWork, waitHint, type OwnWork } from "./work-own-records.js";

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
}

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

/** What the turn of a session is shown of its work; a turn without one is shown none. */
export async function terminalWorkOf(
  storage: ProjectStorage,
  session: TerminalWorkSession | undefined,
): Promise<TerminalWork> {
  if (session === undefined) return NONE;
  const agent = await session.agent;
  const names = await namesFor(storage, agentOf(agent), session.names);
  return terminalWorkContext(storage, agent, session.digest, names);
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
  return `${list} called nobody: no work links you, and a name asks nothing. Give work with \`lervo work assign\`, or send it on a record with \`lervo work return\`.`;
}

export function terminalWorkContext(
  storage: ProjectStorage,
  session: SessionAgent | null,
  sessionDigest?: string,
  names: ReadonlyMap<string, string> = new Map(),
): TerminalWork {
  const agent = agentOf(session);
  if (agent === null) return NONE;
  let own: OwnWork;
  let fromOwner: boolean;
  let named: string | null;
  try {
    const ledger = readWorkLedger(storage);
    own = ownWork(ledger, agent);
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
  if (mine.length === 0 && forOwner.length === 0)
    return named === null ? NONE : { headline: named, lines: [] };
  const counts = [
    ...(mine.length === 0 ? [] : [count(mine.length, "is yours", "are yours")]),
    ...(forOwner.length === 0
      ? []
      : [count(forOwner.length, "waits for the owner", "wait for the owner")]),
  ];
  return {
    headline: [
      `Lervo work: ${counts.join(", ")} (\`lervo work list\`).`,
      ...(named === null ? [] : [named]),
    ].join("\n"),
    lines: [
      ...lines(mine, (record) =>
        own.move.includes(record) ? moveHint(record) : waitHint(record, agent, own),
      ),
      ...(forOwner.length === 0
        ? []
        : [
            "Waiting for the owner; take up what the owner's message answers with `lervo work return`:",
            ...lines(forOwner, ownerHint),
          ]),
    ],
  };
}
