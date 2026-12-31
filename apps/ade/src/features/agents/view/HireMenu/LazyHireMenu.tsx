import { viewChunk } from "../../../../chunks";
import { withMessages } from "../../../../i18n/catalog";
import { useMenuChunk } from "../menu-chunk";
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

/** The hire menu, from its chunk (`useMenuChunk`). */
export function HireMenu(props: HireMenuProps) {
  const state = useMenuChunk(chunk, props.onClose);
  if (state.kind !== "loaded") return null;
  const View = state.view;
  // motion: Overlays: command palette, menus, popovers
  return <View {...props} />;
}
