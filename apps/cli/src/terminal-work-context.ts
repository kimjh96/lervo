// The work every turn is shown (ADR-0700): the agent's own in this conversation, so it survives
// compaction and new sessions, and in a turn the owner's message started also what waits for the
// owner. Nobody else's work is shown, and no count of it.
import type { ProjectStorage } from "@lervo/project-storage";
import {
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
}

/** What the turn of a session is shown of its work; a turn without one is shown none. */
export async function terminalWorkOf(
  storage: ProjectStorage,
  session: TerminalWorkSession | undefined,
): Promise<TerminalWork> {
  return session === undefined
    ? NONE
    : terminalWorkContext(storage, await session.agent, session.digest);
}

export function terminalWorkContext(
  storage: ProjectStorage,
  session: SessionAgent | null,
  sessionDigest?: string,
): TerminalWork {
  if (session === null || session.conversationId === null) return NONE;
  const agent: WorkAgent = {
    kind: "agent",
    agentId: session.agentId,
    workspaceId: session.conversationId,
  };
  let own: OwnWork;
  let fromOwner: boolean;
  try {
    const ledger = readWorkLedger(storage);
    own = ownWork(ledger, agent);
    fromOwner = startedByOwner(ledger, agent, sessionDigest);
  } catch {
    // Never a turn's failure, and never read as having no work (rule_71ba2fb3).
    return {
      headline: "Lervo could not read your work (work_unchecked). `lervo work list` tries again.",
      lines: [],
    };
  }
  const mine = [...own.move, ...own.waits];
  const forOwner = fromOwner ? own.forOwner : [];
  if (mine.length === 0 && forOwner.length === 0) return NONE;
  const counts = [
    ...(mine.length === 0 ? [] : [count(mine.length, "is yours", "are yours")]),
    ...(forOwner.length === 0
      ? []
      : [count(forOwner.length, "waits for the owner", "wait for the owner")]),
  ];
  return {
    headline: `Lervo work: ${counts.join(", ")} (\`lervo work list\`).`,
    lines: [
      ...lines(mine, (record) =>
        own.move.includes(record) ? moveHint(record) : waitHint(record, agent),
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
