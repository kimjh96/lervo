import { ChunkFailure, useViewChunk, viewChunk } from "../../../../chunks";
import { withMessages } from "../../../../i18n/catalog";

// The welcome shows only until the first project is added, so it loads as its own chunk and the
// start screen's bundle carries none of it (ADE performance, "Size"). The frame loads it right
// after the first paint, before the core's lists can say that this is the first run.
const chunk = viewChunk(() =>
  withMessages("first-run", () => import("./FirstRunWelcome")).then(
    (module) => module.FirstRunWelcome,
  ),
);

/** Loads the welcome's chunk ahead of the core's lists. */
export function preloadFirstRunWelcome(): void {
  void chunk.load();
}

/**
 * Whether the welcome's chunk has settled, loaded or failed. `wanted` loads it when the first run
 * comes before the frame's preload did, and the start screen shows nothing until it settles, as it
 * does until the lists arrive, so no other view shows and is then replaced.
 */
export function useFirstRunWelcome(wanted: boolean): boolean {
  return useViewChunk(chunk, wanted).kind !== "waiting";
}

/**
 * The welcome, from its chunk; once `useFirstRunWelcome` settled it renders at once. A chunk that
 * could not load says so where the welcome would be.
 */
export function FirstRunWelcome() {
  const state = useViewChunk(chunk);
  if (state.kind === "failed")
    return <ChunkFailure code={state.code} size="meta" place="content" />;
  if (state.kind === "waiting") return null;
  const View = state.view;
  // motion: Changing views
  return <View />;
}
