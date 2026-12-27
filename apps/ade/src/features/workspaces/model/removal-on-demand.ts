// Most launches remove nothing, so the start screen's bundle carries only what a removal left
// (`kept-changes.ts`, `left-folders.ts`), and its steps load with the first removal (ADE
// performance, "Size").
import { VIEW_UNAVAILABLE, viewChunk } from "../../../chunks";
import { RequestFailure } from "../../../ports";

type Removal = typeof import("./retire");

const chunk = viewChunk(() => import("./retire"));

/**
 * Removes a workspace (`retire.ts`), or fails with `view_unavailable` before anything was done when
 * the steps' code could not load.
 */
export const retireWorkspace: Removal["retireWorkspace"] = async (input) => {
  const loaded = await chunk.load();
  if (loaded === null) throw new RequestFailure(VIEW_UNAVAILABLE);
  return loaded.retireWorkspace(input);
};
