import { useViewSeen } from "@lervo/ui";
import { useCallback, useLayoutEffect, useRef } from "react";

import { afterFrames, FRAMES_TO_ARRIVE } from "./scroll-thread";

/**
 * Whether the thread that scrolls already has the list's element. WebKit hands it over in the first
 * frame that draws it, and a view that waits unseen is not drawn: its list scrolls to its place in
 * the page alone. The thread counts a distance that comes with that first frame from the element's
 * start, not from where the page has it.
 *
 * A question told just before its conversation showed opened room for its card in that frame. The
 * page then had the view at its end, 4,871 px down, and the thread drew it 588 px above that, over
 * rows that were not mounted: the conversation was blank until the next scroll (pli_56123ff3).
 */
export function useKnownToThread(): () => boolean {
  const seen = useViewSeen();
  const known = useRef(false);
  useLayoutEffect(() => {
    if (!seen) return;
    let shown = true;
    afterFrames(FRAMES_TO_ARRIVE, () => {
      known.current = shown;
    });
    return () => {
      shown = false;
      known.current = false;
    };
  }, [seen]);
  return useCallback(() => known.current, []);
}
