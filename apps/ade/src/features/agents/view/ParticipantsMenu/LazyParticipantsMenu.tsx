import { viewChunk } from "../../../../chunks";
import { useMenuChunk } from "../menu-chunk";
import type { ParticipantsMenuProps } from "./ParticipantsMenu";

// The menu shows only when the person presses the start card's chip, so it loads as its own chunk,
// as the hire menu does (ADE performance, "Size"). The frame loads it right after the first paint,
// so a press never waits for it.
const chunk = viewChunk(() =>
  import("./ParticipantsMenu").then((module) => module.ParticipantsMenu),
);

/** Loads the menu's chunk ahead of the first press of the chip. */
export function preloadParticipantsMenu(): void {
  void chunk.load();
}

/** The participants menu, from its chunk (`useMenuChunk`). */
export function ParticipantsMenu(props: ParticipantsMenuProps) {
  const state = useMenuChunk(chunk, props.onClose);
  if (state.kind !== "loaded") return null;
  const View = state.view;
  // motion: Overlays: command palette, menus, popovers
  return <View {...props} />;
}
