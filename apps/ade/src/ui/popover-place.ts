// Where a small popover hangs from the text that opened it, such as an @Name pill, so it stays
// inside the window (Lervo ADE rooms, "Mentions"). It hangs under the text, left edges aligned; near
// the window's right edge it moves left, and near its bottom it hangs above the text instead.
import { type RefObject, useLayoutEffect, useRef, useState } from "react";

import { sizes } from "../design/generated/sizes";

/** How far from the text the popover hangs (`space.6`). */
const GAP = sizes.space["6"];
/** How close to the window's edge the popover may come (`space.8`). */
const MARGIN = sizes.space["8"];

interface Box {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
}

/** Where the popover's top-left corner goes, and whether it hangs above the text. */
export interface Placement {
  readonly top: number;
  readonly left: number;
  readonly above: boolean;
}

/**
 * The placement of a popover of `size` for text at `anchor` in a window of `view`: under the text
 * while it fits there, else above it when that fits, else on the side with more room; and as far
 * left as the text's left edge, unless the window's right edge is nearer.
 */
export function popoverPlacement(
  anchor: Box,
  size: { readonly width: number; readonly height: number },
  view: { readonly width: number; readonly height: number },
  gap = GAP,
  margin = MARGIN,
): Placement {
  const below = anchor.bottom + gap;
  const roomBelow = view.height - margin - below;
  const roomAbove = anchor.top - gap - margin;
  const above = size.height > roomBelow && (size.height <= roomAbove || roomAbove > roomBelow);
  const top = above ? anchor.top - gap - size.height : below;
  const right = view.width - margin - size.width;
  const left = Math.max(margin, Math.min(anchor.left, right));
  return { top, left, above };
}

/**
 * A popover's placement from the text that opens it. `hang` takes the text when the popover is
 * about to open, and `at` is where the popover first hangs: under the text, left edges aligned.
 * Once it shows, its size is measured before the frame is painted, and the place element that
 * `place` refers to moves inside the window, so the popover never shows in one place and then
 * moves. The place stays after closing, so the popover fades out where it was.
 */
export function usePopoverPlace(
  open: boolean,
  popover: RefObject<HTMLElement | null>,
): {
  readonly hang: (text: HTMLElement) => void;
  readonly at: { readonly top: number; readonly left: number } | null;
  readonly place: RefObject<HTMLDivElement | null>;
} {
  const [anchor, setAnchor] = useState<Box | null>(null);
  const place = useRef<HTMLDivElement | null>(null);
  const hang = (text: HTMLElement) => {
    const box = text.getBoundingClientRect();
    setAnchor({ top: box.top, bottom: box.bottom, left: box.left });
  };
  useLayoutEffect(() => {
    const shown = popover.current;
    const where = place.current;
    if (!open || anchor === null || shown === null || where === null) return;
    // The layout size, which the opening's scale does not change.
    const placed = popoverPlacement(
      anchor,
      { width: shown.offsetWidth, height: shown.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    );
    where.style.top = `${placed.top}px`;
    where.style.left = `${placed.left}px`;
    // Above the text, it rises from its bottom edge.
    where.style.setProperty("--overlay-origin", placed.above ? "bottom left" : "top left");
  }, [open, anchor, popover]);
  const at = anchor === null ? null : { top: anchor.bottom + GAP, left: anchor.left };
  return { hang, at, place };
}
