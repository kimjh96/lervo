import { Presence } from "@lervo/ui";

import { ChunkFailure, useViewChunk, viewChunk } from "../../../../chunks";
import { withMessages } from "../../../../i18n/catalog";
import { useAddedHooks } from "../../../projects";

// The notice shows only after a project was added, so it loads as its own chunk and the start
// screen's bundle carries none of it (ADE performance, "Size"). The frame loads it right after the
// first paint, so adding a project never waits for it.
const chunk = viewChunk(() =>
  withMessages("added-hooks", () => import("./AddedHooksNotice")).then(
    (module) => module.AddedHooksNotice,
  ),
);

/** Loads the notice's chunk ahead of the first added project. */
export function preloadAddedHooksNotice(): void {
  void chunk.load();
}

/**
 * What adding a project did with its provider hooks, once the chunk loaded. A chunk that could not
 * load says so where the notice would be, while there is something to say.
 */
export function AddedHooksNotice() {
  const shown = useAddedHooks((state) => state.added !== null);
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
