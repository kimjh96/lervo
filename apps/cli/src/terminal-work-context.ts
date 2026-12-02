// The work every turn is shown (ADR-0700): what waits for the agent's own move in this conversation,
// so it survives compaction and new sessions. Nobody else's work is shown, and no count of it.
import type { ProjectStorage } from "@lervo/project-storage";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

import type { SessionAgent } from "./session-agent.js";
import { workLine } from "./work-command-text.js";
import { moveHint, ownWork } from "./work-own-records.js";

/** At most this many reach a turn; the rest stay one `lervo work list` away. */
const MAXIMUM_WORK_LINES = 6;

export function terminalWorkContextLines(
  storage: ProjectStorage,
  session: SessionAgent | null,
): string[] {
  if (session === null || session.conversationId === null) return [];
  let move;
  try {
    ({ move } = ownWork(readWorkLedger(storage), {
      kind: "agent",
      agentId: session.agentId,
      workspaceId: session.conversationId,
    }));
  } catch {
    // Never a turn's failure, and never read as having no work (rule_71ba2fb3).
    return ["Lervo could not read your work (work_unchecked). `lervo work list` tries again."];
  }
  if (move.length === 0) return [];
  const rest = move.length - MAXIMUM_WORK_LINES;
  return [
    `Lervo work: ${move.length} ${move.length === 1 ? "waits" : "wait"} for your move (\`lervo work list\`).`,
    ...move.slice(0, MAXIMUM_WORK_LINES).map((record) => workLine(record, moveHint(record))),
    ...(rest > 0 ? [`- ${rest} more`] : []),
  ];
}
