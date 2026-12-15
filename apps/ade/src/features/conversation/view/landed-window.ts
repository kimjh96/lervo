import { useState } from "react";

import { landsWhole, letGoOnRender, roomOnRender } from "./end-room";

/**
 * The window the list shows and the room under its rows, changed in the render that shows a new
 * window, so the commit that shows it moves no row. While the reader scrolls, a window whose change
 * at its newest end the room cannot take whole waits, whole, until they rest (`landsWhole`): its
 * rows read more of it than its items, its turn lines, its end row, and whether it ends before the
 * live end, and held as items alone, 185.8 px changed below the reader under their scroll and
 * 300 px was written back over it (layout check under load, 2026-12-15; pli_39f42f88).
 */
export function useLandedWindow<
  W extends { readonly items: readonly { readonly itemId: string }[]; readonly hasLater: boolean },
>(
  given: W,
  following: boolean,
  sizeOf: (item: W["items"][number]) => number,
): {
  shown: W;
  room: number;
  setRoom: (room: number) => void;
  /** The place of the later items the window let go, which the room keeps at rest. */
  kept: number;
  /** Tells whether the reader scrolls, as their input begins and rests. */
  setScrolling: (scrolling: boolean) => void;
} {
  const [room, setRoom] = useState(0);
  const [shown, setShown] = useState(given);
  // The place of the later items the window let go, counted apart from the room (`letGoOnRender`).
  const [letGo, setLetGo] = useState(0);
  // Whether the reader scrolls, told as their input begins and rests, so a change that waits for
  // their rest renders then.
  const [scrolling, setScrolling] = useState(false);
  const change = { was: shown.items, now: given.items, sizeOf };
  const whole = () => landsWhole({ room, keeps: given.hasLater, ...change });
  if (shown !== given && (following || !scrolling || whole())) {
    setShown(given);
    const next = roomOnRender({ room, ...change, following });
    if (next !== room) setRoom(next);
    const place = given.hasLater ? letGoOnRender({ place: letGo, ...change, following }) : 0;
    if (place !== letGo) setLetGo(place);
  }
  return { shown, room, setRoom, kept: shown.hasLater ? letGo : 0, setScrolling };
}
