import { useEffect } from "react";

import { useViewChunk, viewChunk } from "../../../../chunks";
import { withMessages } from "../../../../i18n/catalog";
import { addUnavailable } from "../../model/add";
import { useProjectStore } from "../../model/store";

// The sheet shows only when the person adds a project, so it loads as its own chunk and the start
// screen's bundle carries none of it (ADE performance, bundle budget). The frame loads the chunk
// right after the first paint, so opening the sheet never waits for it.
const chunk = viewChunk(() =>
  withMessages("project-sheet", () => import("./AddProjectSheet")).then(
    (module) => module.AddProjectSheet,
  ),
);

/** Loads the project sheet ahead of the first time the person adds a project. */
export function preloadProjectSheet(): void {
  void chunk.load();
}

/**
 * The project sheet, from its chunk once it loaded. When the chunk could not load, opening the sheet
 * closes it, and the add's failure line, where the person started adding, says why and offers
 * Restart, since in headless WebKit a module that could not load failed again in the same page.
 */
export function AddProjectSheet() {
  const opened = useProjectStore((store) => store.sheet !== null);
  const state = useViewChunk(chunk, false);
  useEffect(() => {
    if (!opened) return;
    void chunk.load().then(() => {
      const now = chunk.state();
      if (now.kind === "failed" && useProjectStore.getState().sheet !== null)
        addUnavailable(now.code);
    });
  }, [opened]);
  if (state.kind !== "loaded") return null;
  const View = state.view;
  // motion: Overlays: command palette, menus, popovers
  return <View />;
}
