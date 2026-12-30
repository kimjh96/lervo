// Why the knowledge store's ledger fold was last not kept beside the store (pli_6fd8ab2c), as an
// attention issue. Until one is kept, every new process that reads the store, each Git-hook gate
// and each hook the context server does not serve, folds the store's whole ledger again, which once
// pushed the gate past its watchdog; a fold no process can keep must be seen (rule_6fe42568).
// The rows of agents' memory are kept beside the store the same way (pli_2dcd4354).
import { knowledgeStoreDirectoryOf } from "@lervo/project-storage";
import {
  type KeptFoldNote,
  readAgentMemoryRowsNote,
  readKnowledgeStoreFoldNote,
} from "@lervo/repository-knowledge-runtime";

import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";

type Issue = TerminalLifecycleInspection["issues"][number];

// Each reason a fold is noted for has its command; a new reason fails the type check here.
type Reason = KeptFoldNote["reason"] | "unknown";

const AGAIN =
  "until a fold is kept, every Git-hook gate and every hook the context server does not serve folds the store's whole ledger again";

const COMMANDS: Record<Reason, string> = {
  unwritable: `let Lervo write the ledger folder of the knowledge store named in the detail; ${AGAIN}`,
  over_bound: `report it to the Lervo maintainers: the fold is larger than a fold is kept at; ${AGAIN}`,
  unencodable: `report it to the Lervo maintainers: the fold holds a value the fold file cannot keep; ${AGAIN}`,
  busy: `another process kept writing the fold while this one kept it; a later read keeps it again, and if the issue stays, report it to the Lervo maintainers; ${AGAIN}`,
  no_code_identity: `report it to the Lervo maintainers: the installed code that folds the store could not be identified; ${AGAIN}`,
  unknown: `report it to the Lervo maintainers: the note of why the fold was not kept does not read; ${AGAIN}`,
};

const ROWS_AGAIN =
  "until the rows are kept, every lervo agent memory show and recall reads the store's whole ledger and every agent's texts again";

const ROWS_COMMANDS: Record<Reason, string> = {
  unwritable: `let Lervo write the agent-memory folder of the knowledge store named in the detail; ${ROWS_AGAIN}`,
  over_bound: `report it to the Lervo maintainers: the rows are larger than such a file is kept at; ${ROWS_AGAIN}`,
  unencodable: `report it to the Lervo maintainers: the rows hold a value the file cannot keep; ${ROWS_AGAIN}`,
  busy: `another process kept writing the rows while this one read them; a later read uses them again, and if the issue stays, report it to the Lervo maintainers; ${ROWS_AGAIN}`,
  no_code_identity: `report it to the Lervo maintainers: the installed code that keeps the rows could not be identified; ${ROWS_AGAIN}`,
  unknown: `report it to the Lervo maintainers: the note of why the rows were not kept does not read; ${ROWS_AGAIN}`,
};

/** One issue when `note` says why a file beside the store at `directory` was not kept, or none. */
function unkeptIssue(
  directory: string,
  note: KeptFoldNote | "unknown" | null,
  issue: { code: string; commands: Record<Reason, string>; at: string },
): Issue[] {
  if (note === null) return [];
  if (note === "unknown")
    return [{ code: `${issue.code}_unknown`, command: issue.commands.unknown, detail: directory }];
  const detail = [
    directory,
    ...(note.code === null ? [] : [note.code]),
    ...(note.bytes === null ? [] : [`${note.bytes} bytes`]),
    `at ${issue.at} ${note.seq}`,
  ].join(" · ");
  return [{ code: `${issue.code}_${note.reason}`, command: issue.commands[note.reason], detail }];
}

/** The checkout's store directory, or `null` when its manifest, which names it, does not load. */
async function storeDirectory(root: string): Promise<string | null> {
  // The report says on its own that a manifest does not load.
  return knowledgeStoreDirectoryOf(root).catch(() => null);
}

/** One issue when the last fold of the checkout's knowledge store was not kept, or none. */
export async function readKnowledgeStoreFoldAttention(root: string): Promise<Issue[]> {
  const directory = await storeDirectory(root);
  if (directory === null) return [];
  return unkeptIssue(directory, readKnowledgeStoreFoldNote(directory), {
    code: "knowledge_store_fold",
    commands: COMMANDS,
    at: "event",
  });
}

/** One issue when the rows of agents' memory were last not kept beside the store, or none. */
export async function readAgentMemoryRowsAttention(root: string): Promise<Issue[]> {
  const directory = await storeDirectory(root);
  if (directory === null) return [];
  return unkeptIssue(directory, readAgentMemoryRowsNote(directory), {
    code: "agent_memory_rows",
    commands: ROWS_COMMANDS,
    at: "event",
  });
}
