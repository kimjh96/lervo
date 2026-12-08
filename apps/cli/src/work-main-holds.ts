// ADR-0771: whether the project's main branch holds the commit a take names for a result that names
// none. Only Git can say, so `lervo work done` reads it before the move and the rules decide.
import type { WorkRecord } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import type { WorkCaller } from "./work-caller.js";
import { gitWorkspaceBase } from "./workspace-base.js";

export interface TakeOnMain {
  /** Main holds the commit; false when nothing was asked. */
  readonly onMain: boolean;
  /** The main branch Git was asked about; null when nothing was asked. */
  readonly branch: string | null;
}

const NOT_ASKED: TakeOnMain = { onMain: false, branch: null };

/**
 * Asks Git only when a commit is named for a result that names none, so every other `done` reads
 * nothing more. A repository whose main branch Lervo cannot tell refuses with that reason, so the
 * take is never refused as off main when Lervo could not look (rule_71ba).
 */
export async function readTakeOnMain(
  root: string,
  caller: Pick<WorkCaller, "branchHolds">,
  record: Pick<WorkRecord, "result"> | undefined,
  commit: string | null,
): Promise<TakeOnMain> {
  if (commit === null || record?.result == null || record.result.commit !== null) return NOT_ASKED;
  const main = await gitWorkspaceBase(root)
    .defaultBranch()
    .catch((error: unknown) => {
      throw new CommandFailure(
        "work_main_unknown",
        `Lervo could not tell the project's main branch, so it cannot take this result on ${commit}; nothing was changed (${error instanceof Error ? error.message : String(error)}).`,
      );
    });
  const holding = await caller.branchHolds(main.branch, commit);
  return { onMain: holding.held, branch: main.branch };
}
