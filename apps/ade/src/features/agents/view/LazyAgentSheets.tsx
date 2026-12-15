import { useEffect } from "react";

import { useViewChunk, viewChunk } from "../../../chunks";
import { withMessages } from "../../../i18n/catalog";
import { sheetUnavailable } from "../model/roles";
import { useAgentStore } from "../model/store";

// The sheets show only when the person opens one, so they load as their own chunk and the start
// screen's bundle carries none of them (ADE performance, bundle budget). The frame loads the
// chunk right after the first paint, so opening a sheet never waits for it.
const chunk = viewChunk(() =>
  withMessages("agent-sheets", () => import("./AgentSheets")).then((module) => module.AgentSheets),
);

/** Loads the agents' sheets ahead of the first one the person opens. */
export function preloadAgentSheets(): void {
  void chunk.load();
}

/**
 * The agents' sheets, from their chunk once it loaded. Opening a sheet loads the chunk again if it
 * could not load before; if it still cannot, the sheet closes and the agents' failure line, where
 * the person opened it, says why, so opening it again is the retry.
 */
export function AgentSheets() {
  const opened = useAgentStore((store) => store.sheet !== null);
  const state = useViewChunk(chunk, false);
  useEffect(() => {
    if (!opened) return;
    void chunk.load().then(() => {
      const now = chunk.state();
      if (now.kind === "failed" && useAgentStore.getState().sheet !== null)
        sheetUnavailable(now.code);
    });
  }, [opened]);
  if (state.kind !== "loaded") return null;
  const View = state.view;
  // motion: Overlays: command palette, menus, popovers
  return <View />;
}
