import { useEffect, useState } from "react";

import { withMessages } from "../../../i18n/catalog";
import { useProjectStore } from "../model/store";
import type { AddProjectSheet as Sheet } from "./AddProjectSheet";

type SheetView = typeof Sheet;

// The sheet shows only when the person adds a project, so it loads as its own chunk and the start
// screen's bundle carries none of it (ADE performance, bundle budget). The frame loads the chunk
// right after the first paint, so opening the sheet never waits for it.
let loaded: SheetView | null = null;
let loading: Promise<SheetView> | null = null;
const load = (): Promise<SheetView> =>
  (loading ??= withMessages("project-sheet", () => import("./AddProjectSheet")).then(
    (module) => (loaded = module.AddProjectSheet),
  ));

/** Loads the project sheet ahead of the first time the person adds a project. */
export function preloadProjectSheet(): void {
  void load();
}

/** The project sheet, from its chunk once the chunk loaded or the sheet opened. */
export function AddProjectSheet() {
  const opened = useProjectStore((store) => store.sheet !== null);
  const [View, setView] = useState<SheetView | null>(() => loaded);
  useEffect(() => {
    if (View === null && (opened || loaded !== null))
      void load().then((view) => setView(() => view));
  }, [View, opened]);
  // motion: Overlays: command palette, menus, popovers
  return View === null ? null : <View />;
}
