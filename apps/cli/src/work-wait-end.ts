// `lervo work wait-end <directory>` (ADR-0730): the wait's end in the repository's records, which
// the runner of a run wait asks for once its program ended. The runner holds no store, so this
// short command opens it for that one write and ends (pli_0a33418a).
import { openProjectStorage } from "@lervo/project-storage";
import { handedWaitEnded } from "@lervo/repository-knowledge";
import { moveWork } from "@lervo/repository-knowledge-runtime";

import {
  exitPath,
  readJson,
  requestPath,
  type HandedRunExit,
  type HandedRunRequest,
} from "./work-wait-run-files.js";

/** The wait's end in the repository's records: met, or timed out at the deadline. */
export async function writeHandedRunEnd(
  request: HandedRunRequest,
  exit: HandedRunExit,
  now: Date,
): Promise<void> {
  const storage = await openProjectStorage(request.root);
  try {
    const move = moveWork(
      storage,
      (ledger) =>
        handedWaitEnded(ledger, {
          itemId: request.itemId,
          since: request.since,
          ended: exit.timedOut ? "timeout" : "met",
          exit: { exitCode: exit.exitCode, signal: exit.signal },
        }),
      { now: now.toISOString(), executedBy: null },
    );
    if (!move.ok) throw new Error(move.code);
  } finally {
    await storage.close();
  }
}

/**
 * Writes the end of the wait in `directory` from its request and its exit, and answers 0; 1 when
 * either file does not read, which leaves the end to the core. A refusal of the records throws.
 */
export async function runWaitEndProcess(directory: string): Promise<number> {
  const request = await readJson<HandedRunRequest>(requestPath(directory));
  const exit = await readJson<HandedRunExit>(exitPath(directory));
  if (request === null || exit === null) return 1;
  await writeHandedRunEnd(request, exit, new Date());
  return 0;
}
