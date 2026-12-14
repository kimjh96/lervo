import { useEffect, useState } from "react";

import { withMessages } from "../../../i18n/catalog";
import type { HireMenu as Menu, HireMenuProps } from "./HireMenu";

type MenuView = typeof Menu;

// The hire menu shows only when the person presses the plus, so it loads as its own chunk with the
// roles' summaries, and the start screen's bundle carries none of it (ADE performance, "Size"). The
// frame loads it right after the first paint, so pressing the plus never waits for it.
let loaded: MenuView | null = null;
let loading: Promise<MenuView> | null = null;
const load = (): Promise<MenuView> =>
  (loading ??= withMessages("hire-menu", () => import("./HireMenu")).then(
    (module) => (loaded = module.HireMenu),
  ));

/** Loads the hire menu's chunk ahead of the first press of the plus. */
export function preloadHireMenu(): void {
  void load();
}

/** The hire menu, from its chunk; one opened before the chunk loaded shows once it has. */
export function HireMenu(props: HireMenuProps) {
  const [View, setView] = useState<MenuView | null>(() => loaded);
  useEffect(() => {
    if (View === null) void load().then((view) => setView(() => view));
  }, [View]);
  // motion: Overlays: command palette, menus, popovers
  return View === null ? null : <View {...props} />;
}
