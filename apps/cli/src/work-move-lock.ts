// One `lervo work` change of a project says its words and is written at a time (pli_37505f40). A
// change keeps its words before it is written, so two that overlap would both keep words at the
// revision that only one of them reaches: the refused one replaced the other's words, then took its
// own back, and the change that stood was left without any.
import { isSqliteLockContention } from "@lervo/sqlite-connection";

import { CommandFailure } from "./command-error-output.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import { workWordsDirectory } from "./work-words-store.js";

/** How long a change waits for others of its project; Git is asked before, never under the lock. */
const MOVE_WAIT_MS = 10_000;

const BUSY_MESSAGE =
  "Other changes of this project's work were being written for too long, so nothing was changed. Run the command again.";

/** Runs `write` while no other command of the project changes its work; `work_busy` when it cannot. */
export async function withWorkMoveLock<T>(
  projectId: string,
  environment: NodeJS.ProcessEnv,
  write: () => Promise<T>,
): Promise<T> {
  let held = false;
  try {
    return await withPrivateFileLock(
      `${workWordsDirectory(environment)}-moves-${projectId}`,
      () => {
        held = true;
        return write();
      },
      { waitMs: MOVE_WAIT_MS },
    );
  } catch (error) {
    if (!held && isSqliteLockContention(error)) throw new CommandFailure("work_busy", BUSY_MESSAGE);
    throw error;
  }
}
