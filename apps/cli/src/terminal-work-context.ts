// The work every turn is shown (ADR-0700): the agent's own in this conversation, so it survives
// compaction and new sessions, and in a turn the owner's message started also what waits for the
// owner. Nobody else's work is shown, and no count of it.
import type { ProjectStorage } from "@lervo/project-storage";
import type { WorkAgent, WorkRecord } from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

import type { SessionAgent } from "./session-agent.js";
import { workLine } from "./work-command-text.js";
import { moveHint, ownerHint, ownWork, waitHint, type OwnWork } from "./work-own-records.js";

/** At most this many of each reach a turn; the rest stay one `lervo work list` away. */
const MAXIMUM_WORK_LINES = 6;
/** How every message starts that Lervo brings, such as a teammate's or a call. */
const ROOM_MARK = "[Lervo room]";

function lines(records: readonly WorkRecord[], hint: (record: WorkRecord) => string): string[] {
  const rest = records.length - MAXIMUM_WORK_LINES;
  return [
    ...records.slice(0, MAXIMUM_WORK_LINES).map((record) => workLine(record, hint(record))),
    ...(rest > 0 ? [`- ${rest} more`] : []),
  ];
}

export function terminalWorkContextLines(
  storage: ProjectStorage,
  session: SessionAgent | null,
  prompt?: string,
): string[] {
  if (session === null || session.conversationId === null) return [];
  const agent: WorkAgent = {
    kind: "agent",
    agentId: session.agentId,
    workspaceId: session.conversationId,
  };
  let own: OwnWork;
  try {
    own = ownWork(readWorkLedger(storage), agent);
  } catch {
    // Never a turn's failure, and never read as having no work (rule_71ba2fb3).
    return ["Lervo could not read your work (work_unchecked). `lervo work list` tries again."];
  }
  const mine = [...own.move, ...own.waits];
  const fromOwner = prompt !== undefined && !prompt.startsWith(ROOM_MARK);
  return [
    ...(mine.length === 0
      ? []
      : [
          `Lervo work: ${mine.length} ${mine.length === 1 ? "is" : "are"} yours (\`lervo work list\`).`,
          ...lines(mine, (record) =>
            own.move.includes(record) ? moveHint(record) : waitHint(record, agent),
          ),
        ]),
    ...(fromOwner && own.forOwner.length > 0
      ? [
          "Waiting for the owner; take up what the owner's message answers with `lervo work return`:",
          ...lines(own.forOwner, ownerHint),
        ]
      : []),
  ];
}
