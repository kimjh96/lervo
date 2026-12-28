import { Presence } from "@lervo/ui";

import { ChunkFailure, useViewChunk, viewChunk } from "../../../../chunks";
import { withMessages } from "../../../../i18n/catalog";
import {
  keptNotice,
  unclosedNotice,
  useKeptChanges,
  useLeftFolders,
  useUnclosed,
  useWorkspaceStore,
} from "../../../workspaces";

// The notes show only after a removal kept changes, left a folder, or failed by itself, so they load as their own
// chunk and the start screen's bundle carries none of them (ADE performance, "Size"). The frame
// loads it right after the first paint, so a removal never waits for it.
const chunk = viewChunk(() =>
  withMessages("removal-notes", () => import("./RemovalNotes")).then(
    (module) => module.RemovalNotes,
  ),
);

/** Loads the notes' chunk ahead of the first removal that has something to say. */
export function preloadRemovalNotes(): void {
  void chunk.load();
}

/**
 * What a removal left, from its chunk once the chunk loaded or there is something to say. A chunk
 * that could not load says so where the notes would be, while there is something to say.
 */
export function RemovalNotes() {
  const kept = useKeptChanges((state) => keptNotice(state) !== null);
  const left = useLeftFolders((state) => state.paths.length + state.unread.length > 0);
  const failures = useUnclosed((state) => state.failures);
  const unclosed = useWorkspaceStore(
    (state) => unclosedNotice(failures, state.workspaces) !== null,
  );
  const shown = kept || left || unclosed;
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
