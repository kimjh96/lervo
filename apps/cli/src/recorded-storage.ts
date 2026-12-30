// The storage a command only reads. Opening a project's storage makes its store when there is none,
// so a command that promises to change nothing looks first whether the folder has one, and says only
// what it saw: that a store is not there does not show that there never was one.
import type { MissingEventStore } from "@lervo/diagnostics";
import { messageText } from "@lervo/message-catalog";
import { inspectProjectStore, type ProjectStorage } from "@lervo/project-storage";

import { CommandFailure } from "./command-error-output.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliServices } from "./types.js";

/** The folder has no event store, so there is nothing to look a request up in. */
const NO_RECORDS = "project_records_missing";

/** What a look found where a folder has no event store, and the words that say so. */
export interface MissingRecords {
  source: MissingEventStore;
  message: string;
}

/** Looks at what `root` holds in place of an event store, and whether its repository has one. */
export async function lookForMissingRecords(root: string): Promise<MissingRecords> {
  if ((await inspectProjectStore(root)).content)
    return { source: "content_left", message: messageText("records.contentLeft", { root }) };
  const { executionRoot, evidenceRoot } = await resolveCommandRoots(root, undefined, () => {});
  if (executionRoot !== evidenceRoot && (await inspectProjectStore(evidenceRoot)).store)
    return {
      source: "in_repository",
      message: messageText("records.inRepository", { root: evidenceRoot }),
    };
  return { source: "missing", message: messageText("records.none", {}) };
}

/** Opens the records of the project at `root`, or fails with `project_records_missing`. */
export async function openRecordedStorage(
  root: string,
  services: Pick<CliServices, "openExistingProjectStorage">,
): Promise<ProjectStorage> {
  const storage = await services.openExistingProjectStorage(root);
  if (storage === null)
    throw new CommandFailure(NO_RECORDS, (await lookForMissingRecords(root)).message);
  return storage;
}
