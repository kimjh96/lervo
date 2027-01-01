import { useContext, useLayoutEffect, useState } from "react";
import { Arriving, ownArrival, useViewBegun, useViewWait } from "@lervo/ui";

/** How the list first showed: with the view around it, or on its own; null until it shows. */
export type Placed = "now" | "arrive" | null;

/**
 * When the list first shows, and what the view around it does until then. It shows once it has
 * settled at its end, so no frame shows its rows on the way there; it then fades in. A list placed
 * while its view still arrives shows at once, and fades with it alone. One that continues a list
 * already on screen, such as new work's first message, shows in the commit that first has its rows.
 *
 * While rows are still to come (`awaited`), the view waits unseen, so the one before it stands. A
 * view whose arrival began without them leaves the scroller to fade in on its own (`arrival`).
 */
export function usePlacement(
  { awaited, hasRows, settled }: { awaited: boolean; hasRows: boolean; settled: boolean },
  continues: boolean,
): { placed: Placed; arrival: Partial<typeof ownArrival> } {
  const [placed, setPlaced] = useState<Placed>(null);
  const begun = useViewBegun();
  const arriving = useContext(Arriving) && !begun;
  useViewWait(placed === null && awaited);
  // `lervo:` marks time each step of opening a conversation for the interface harness.
  useLayoutEffect(() => {
    if (hasRows) performance.mark("lervo:conversation-rows");
  }, [hasRows]);
  useLayoutEffect(() => {
    if (placed !== null || !hasRows || !(continues || settled)) return;
    performance.mark("lervo:conversation-placed");
    // Placed after its mark above; placing it during render would skip that mark.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPlaced(continues || arriving ? "now" : "arrive");
  }, [placed, hasRows, settled, continues, arriving]);
  return { placed, arrival: begun && placed !== "now" ? ownArrival : {} };
}
