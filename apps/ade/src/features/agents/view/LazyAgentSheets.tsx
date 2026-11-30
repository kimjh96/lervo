import { useEffect, useState } from "react";

import { withMessages } from "../../../i18n/catalog";
import { useAgentStore } from "../model/store";
import type { AgentSheets as Sheets } from "./AgentSheets";

type SheetsView = typeof Sheets;

// The sheets show only when the person opens one, so they load as their own chunk and the start
// screen's bundle carries none of them (ADE performance, bundle budget). The frame loads the
// chunk right after the first paint, so opening a sheet never waits for it.
let loaded: SheetsView | null = null;
let loading: Promise<SheetsView> | null = null;
const load = (): Promise<SheetsView> =>
  (loading ??= withMessages("agent-sheets", () => import("./AgentSheets")).then(
    (module) => (loaded = module.AgentSheets),
  ));

/** Loads the agents' sheets ahead of the first one the person opens. */
export function preloadAgentSheets(): void {
  void load();
}

/** The agents' sheets, from their chunk once the chunk loaded or a sheet opened. */
export function AgentSheets() {
  const opened = useAgentStore((store) => store.sheet !== null);
  const [View, setView] = useState<SheetsView | null>(() => loaded);
  useEffect(() => {
    if (View === null && (opened || loaded !== null))
      void load().then((view) => setView(() => view));
  }, [View, opened]);
  // motion: Overlays: command palette, menus, popovers
  return View === null ? null : <View />;
}
