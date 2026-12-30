// Finished assignments, of background knowledge work and of closed conversations, that Lervo could
// not close or archive, as one attention issue.
import { WORKFORCE_LOCK_FILE } from "@lervo/agent-workforce";
import { readLeftAssignments } from "@lervo/repository-knowledge-runtime";

import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";

type Issue = TerminalLifecycleInspection["issues"][number];

/** What the reader does about it. */
const NEXT_STEP = `nothing for one cycle: the next knowledge cycle tries again, and this notice goes when it succeeds. If workforce_busy stays, the ${WORKFORCE_LOCK_FILE} file in the workforce folder of Lervo's coordination records names the process that holds the lock; assignments after the first were then not tried`;

/** One issue while the last knowledge cycle left an assignment it should have closed, or none. */
export async function readLeftAssignmentsAttention(root: string): Promise<Issue[]> {
  const note = await readLeftAssignments(root);
  if (note === null) return [];
  const detail =
    note === "unreadable"
      ? "how many is unknown: the record of them does not read"
      : `${note.total} left: ${note.assignments
          .map((item) => `${item.assignmentId} (${item.code})`)
          .join(", ")}${
          note.total > note.assignments.length
            ? ` and ${note.total - note.assignments.length} more`
            : ""
        }`;
  return [
    {
      code: "stage_assignment_left",
      command: NEXT_STEP,
      detail,
    },
  ];
}
