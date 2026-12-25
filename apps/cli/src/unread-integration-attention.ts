// ADR-0961: a checkout of background knowledge work that stays because the record of its
// integration does not read, as one attention issue.
import { readUnreadIntegrationAttempts } from "@lervo/repository-knowledge-runtime";

import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";

type Issue = TerminalLifecycleInspection["issues"][number];

/** One issue while an integration attempt does not read, or none. */
export async function readUnreadIntegrationAttention(root: string): Promise<Issue[]> {
  const note = await readUnreadIntegrationAttempts(root);
  if (note === null) return [];
  const detail =
    note === "unreadable"
      ? "how many is unknown: the record of them does not read either"
      : `${note.total} not readable, ${note.keptCheckouts} checkouts kept: ${note.recordIds.join(", ")}${
          note.total > note.recordIds.length
            ? ` and ${note.total - note.recordIds.length} more`
            : ""
        }`;
  return [
    {
      code: "integration_attempt_unreadable",
      command:
        "upgrade Lervo if a newer release wrote the record, or restore the named file in the integration-attempts folder of Lervo's coordination records; its checkouts stay until it reads or their knowledge work ends, and this notice goes with the next cycle after that",
      detail,
    },
  ];
}
