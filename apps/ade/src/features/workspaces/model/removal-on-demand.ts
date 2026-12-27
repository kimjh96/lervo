// Most launches remove nothing, so the start screen's bundle carries only what a removal left
// (`kept-changes.ts`, `left-folders.ts`), and its steps load with the first removal (ADE
// performance, "Size").
import { VIEW_UNAVAILABLE, viewChunk } from "../../../chunks";
import { RequestFailure } from "../../../ports";

type Removal = typeof import("./removal");

const chunk = viewChunk(() => import("./removal"));

/** The steps, or `view_unavailable` when their code could not load, before anything was done. */
async function removal(): Promise<Removal> {
  const loaded = await chunk.load();
  if (loaded === null) throw new RequestFailure(VIEW_UNAVAILABLE);
  return loaded;
}

/** Removes a workspace (`retire.ts`). */
export const retireWorkspace: Removal["retireWorkspace"] = async (input) =>
  (await removal()).retireWorkspace(input);

// What a removal left shows only after one, so the steps have loaded when a person acts on it.
/** Brings back what a removal kept (`restore-kept.ts`). */
export const restoreKeptChanges: Removal["restoreKeptChanges"] = async (commands, lists) =>
  (await removal()).restoreKeptChanges(commands, lists);

/** Reads again the folders a removal may have left (`read-left-folders.ts`). */
export const checkLeftFoldersAgain: Removal["checkLeftFoldersAgain"] = async (commands) =>
  (await removal()).checkLeftFoldersAgain(commands);
