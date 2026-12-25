import { relative, resolve } from "node:path";

import {
  cutOffUndoSavesText,
  listCutOffUndoSaves,
  listKeptSaves,
} from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import { within } from "./effect-backup-manifest.js";

/** Adds the saves that cut-off undos still hold to an error, which keeps its class and code. */
export async function withCutOffUndoSaves(
  repositoryRoot: string,
  error: unknown,
): Promise<unknown> {
  if (error instanceof Error)
    error.message += cutOffUndoSavesText(await listCutOffUndoSaves(repositoryRoot));
  return error;
}

/**
 * Refuses to replace or move away a directory that holds a person's save. Both kinds of save live
 * in the derived state, which is otherwise rebuildable, and Lervo cannot rebuild a save.
 */
export async function assertHoldsNoSave(repositoryRoot: string, directory: string): Promise<void> {
  const held = [
    ...(await listKeptSaves(repositoryRoot)).map((save) => save.keptAt),
    ...(await listCutOffUndoSaves(repositoryRoot)).map((save) => save.heldAt),
  ].filter((path) => within(directory, resolve(repositoryRoot, path)));
  if (held.length > 0)
    throw new CommandFailure(
      "person_save_held",
      `${relative(repositoryRoot, directory)} holds ${held.length} save(s) that Lervo cannot rebuild, so nothing was changed: ${held.join(", ")}. Take what you need from them, delete them, then run the command again.`,
    );
}
