import { type RefObject, useLayoutEffect, useState } from "react";

import type { Phase } from "../clause-change";

/**
 * Whether the sentence, once still, is cut short by its room, so it ends in an ellipsis. It
 * measures before the frame paints and again as the room changes, and keeps its answer through a
 * crossing. The clauses' own edges say it, since `scrollWidth` rounds away a cut under a pixel.
 */
export function useCut(sentence: RefObject<HTMLSpanElement | null>, phase: Phase): boolean {
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const room = sentence.current;
    if (phase.kind !== "still" || room === null) return;
    const measure = () => {
      const first = room.firstElementChild?.getBoundingClientRect();
      const last = room.lastElementChild?.getBoundingClientRect();
      if (first === undefined || last === undefined) return;
      const reach = Math.max(first.right, last.right) - Math.min(first.left, last.left);
      setCut(reach > room.getBoundingClientRect().width);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(room);
    return () => observer.disconnect();
  }, [sentence, phase]);
  return cut;
}
