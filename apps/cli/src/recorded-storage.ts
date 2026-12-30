// The storage a command only reads. Opening a project's storage makes its store when there is none,
// so a command that promises to change nothing asks first whether one was ever made.
import type { ProjectStorage } from "@lervo/project-storage";
import { messageText } from "@lervo/message-catalog";

import { CommandFailure } from "./command-error-output.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliServices } from "./types.js";

/** The project at the folder keeps no records, so there is nothing to look a request up in. */
const NO_RECORDS = "project_records_missing";

/** Where the records are when `root` keeps none: a linked worktree's are in its repository. */
async function noRecords(root: string): Promise<CommandFailure> {
  const { executionRoot, evidenceRoot } = await resolveCommandRoots(root, undefined, () => {});
  return new CommandFailure(
    NO_RECORDS,
    executionRoot === evidenceRoot
      ? messageText("records.none", {})
      : messageText("records.inRepository", { root: evidenceRoot }),
  );
}

/** Opens the records of the project at `root`, or fails with `project_records_missing`. */
export async function openRecordedStorage(
  root: string,
  services: Pick<CliServices, "openExistingProjectStorage">,
): Promise<ProjectStorage> {
  const storage = await services.openExistingProjectStorage(root);
  if (storage === null) throw await noRecords(root);
  return storage;
}
