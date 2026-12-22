import { Presence } from "@lervo/ui";

import { ChunkFailure, useViewChunk, viewChunk } from "../../../chunks";
import { withMessages } from "../../../i18n/catalog";
import { keptNotice, useKeptChanges } from "../../workspaces";

// The notice shows only after a workspace was removed with its changes, so it loads as its own
// chunk and the start screen's bundle carries none of it (ADE performance, "Size"). The frame loads
// it right after the first paint, so a removal never waits for it.
const chunk = viewChunk(() =>
  withMessages("kept-changes", () => import("./KeptChangesNotice")).then(
    (module) => module.KeptChangesNotice,
  ),
);

/** Loads the notice's chunk ahead of the first removal that keeps changes. */
export function preloadKeptChangesNotice(): void {
  void chunk.load();
}

/**
 * The kept-changes notice, from its chunk once the chunk loaded or there is something to say. A
 * chunk that could not load says so where the notice would be, while there is something to say.
 */
export function KeptChangesNotice() {
  const shown = useKeptChanges((state) => keptNotice(state) !== null);
  const state = useViewChunk(chunk, shown);
  if (state.kind === "failed")
    return (
      <Presence dwell={false}>
        {/* motion: Coming and going */}
        {shown ? <ChunkFailure code={state.code} size="caption" place="inline" /> : null}
      </Presence>
    );
  if (state.kind === "waiting") return null;
  const View = state.view;
  // motion: Coming and going
  return <View />;
}
