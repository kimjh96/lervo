// Why the knowledge store's ledger fold was last not kept beside the store (pli_6fd8ab2c), as an
// attention issue. Until one is kept, every new process that reads the store, each Git-hook gate
// and each hook the context server does not serve, folds the store's whole ledger again, which once
// pushed the gate past its watchdog; a fold no process can keep must be seen (rule_6fe42568).
import { knowledgeStoreDirectoryOf } from "@lervo/project-storage";
import { type KeptFoldNote, readKnowledgeStoreFoldNote } from "@lervo/repository-knowledge-runtime";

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

/** One issue when the last fold of the checkout's knowledge store was not kept, or none. */
export async function readKnowledgeStoreFoldAttention(root: string): Promise<Issue[]> {
  // A checkout whose manifest does not load has no store to name; the report says so on its own.
  const directory = await knowledgeStoreDirectoryOf(root).catch(() => null);
  if (directory === null) return [];
  const note = readKnowledgeStoreFoldNote(directory);
  if (note === null) return [];
  if (note === "unknown")
    return [{ code: "knowledge_store_fold_unknown", command: COMMANDS.unknown, detail: directory }];
  const detail = [
    directory,
    ...(note.code === null ? [] : [note.code]),
    ...(note.bytes === null ? [] : [`${note.bytes} bytes`]),
    `at event ${note.seq}`,
  ].join(" · ");
  return [{ code: `knowledge_store_fold_${note.reason}`, command: COMMANDS[note.reason], detail }];
}
