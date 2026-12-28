import { useEffect } from "react";

import { useViewChunk, viewChunk } from "../../../../chunks";
import { withMessages } from "../../../../i18n/catalog";
import { hireMenuUnavailable } from "../../model/sheets";
import type { HireMenuProps } from "./HireMenu";

// The hire menu shows only when the person presses the plus, so it loads as its own chunk with the
// roles' summaries, and the start screen's bundle carries none of it (ADE performance, "Size"). The
// frame loads it right after the first paint, so pressing the plus never waits for it.
const chunk = viewChunk(() =>
  withMessages("hire-menu", () => import("./HireMenu")).then((module) => module.HireMenu),
);

/** Loads the hire menu's chunk ahead of the first press of the plus. */
export function preloadHireMenu(): void {
  void chunk.load();
}

/**
 * The hire menu, from its chunk; one opened before the chunk loaded shows once it has. When the
 * chunk could not load, the menu closes, and the agents' failure line, under the plus the person
 * pressed, says why and offers Restart, since in headless WebKit a module that could not load
 * failed again in the same page.
 */
export function HireMenu(props: HireMenuProps) {
  const state = useViewChunk(chunk);
  const { onClose } = props;
  const code = state.kind === "failed" ? state.code : null;
  useEffect(() => {
    if (code === null) return;
    hireMenuUnavailable(code);
    onClose();
  }, [code, onClose]);
  if (state.kind !== "loaded") return null;
  const View = state.view;
  // motion: Overlays: command palette, menus, popovers
  return <View {...props} />;
}
