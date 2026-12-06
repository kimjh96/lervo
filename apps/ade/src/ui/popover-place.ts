// Where a small popover hangs from what opened it, such as an @Name pill or the working line, so it
// stays inside the window (Lervo ADE rooms, "Mentions"). It hangs on its side of the opener, left
// edges aligned; near the window's right edge it moves left, and where its side has no room it
// hangs on the other.
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

import { sizes } from "../design/generated/sizes";

/** How far from its opener a popover hangs (`space.6`). */
const GAP = sizes.space["6"];
/** How close to the window's edge the popover may come (`space.8`). */
const MARGIN = sizes.space["8"];

interface Box {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
}

/** The side of its opener a popover hangs on while it fits there. */
export type PopoverSide = "below" | "above";

/** How a popover hangs: its side, its distance from the opener, and from the window's edge. */
export interface PopoverHang {
  readonly side?: PopoverSide;
  readonly gap?: number;
  readonly margin?: number;
}

/** Where the popover's top-left corner goes, and whether it hangs above its opener. */
export interface Placement {
  readonly top: number;
  readonly left: number;
  readonly above: boolean;
}

/**
 * The placement of a popover of `size` for an opener at `anchor` in a window of `view`: on its side
 * while it fits there, else on the other when that fits, else on the side with more room; and as
 * far left as the opener's left edge, unless the window's right edge is nearer.
 */
export function popoverPlacement(
  anchor: Box,
  size: { readonly width: number; readonly height: number },
  view: { readonly width: number; readonly height: number },
  { side = "below", gap = GAP, margin = MARGIN }: PopoverHang = {},
): Placement {
  const below = anchor.bottom + gap;
  const roomBelow = view.height - margin - below;
  const roomAbove = anchor.top - gap - margin;
  const fitsBelow = size.height <= roomBelow;
  const fitsAbove = size.height <= roomAbove;
  const above =
    side === "above"
      ? fitsAbove || (!fitsBelow && roomAbove > roomBelow)
      : !fitsBelow && (fitsAbove || roomAbove > roomBelow);
  const top = above ? anchor.top - gap - size.height : below;
  const right = view.width - margin - size.width;
  const left = Math.max(margin, Math.min(anchor.left, right));
  return { top, left, above };
}

/** Where a placed popover scales from: the edge it hangs from, at `originX` in the window. */
export function popoverOrigin(placed: Placement, originX: number | null): string {
  const x = originX === null ? "left" : `${String(Math.max(0, originX - placed.left))}px`;
  return `${x} ${placed.above ? "bottom" : "top"}`;
}

/** An opener's box, and the middle of the control the popover rises from, if not its left edge. */
type Anchor = Box & { readonly originX: number | null };

const anchorOf = (opener: HTMLElement, from: HTMLElement | undefined): Anchor => {
  const box = opener.getBoundingClientRect();
  const control = from?.getBoundingClientRect();
  return {
    top: box.top,
    bottom: box.bottom,
    left: box.left,
    originX: control === undefined ? null : control.left + control.width / 2,
  };
};

const sameAnchor = (one: Anchor | null, other: Anchor) =>
  one !== null &&
  one.top === other.top &&
  one.bottom === other.bottom &&
  one.left === other.left &&
  one.originX === other.originX;

/**
 * A popover's placement from what opens it. `hang` takes the opener when the popover is about to
 * open, and, when the popover should rise from one control on a wider opener, such as the chip on
 * the working line, that control too; `at` is where the popover first hangs. Once it shows, its
 * size is measured before the frame is painted, and the place element that `place` refers to moves
 * inside the window, so the popover never shows in one place and then moves. While it shows, it
 * follows its opener when the layout around the opener changes size, as when a card docks above
 * the reply card and lifts the working line. The place stays after closing, so the popover fades
 * out where it was.
 */
export function usePopoverPlace(
  open: boolean,
  popover: RefObject<HTMLElement | null>,
  how: PopoverHang = {},
): {
  readonly hang: (opener: HTMLElement, from?: HTMLElement) => void;
  readonly at: { readonly top: number; readonly left: number } | null;
  readonly place: RefObject<HTMLDivElement | null>;
} {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const opened = useRef<{ opener: HTMLElement; from: HTMLElement | undefined } | null>(null);
  const place = useRef<HTMLDivElement | null>(null);
  const { side = "below", gap = GAP, margin = MARGIN } = how;
  const hang = (opener: HTMLElement, from?: HTMLElement) => {
    opened.current = { opener, from };
    setAnchor(anchorOf(opener, from));
  };
  const hung = anchor !== null;
  useEffect(() => {
    const by = opened.current;
    if (!open || by === null) return;
    // Any box from the opener up to the window's root that changes size can move the opener.
    const follow = new ResizeObserver(() => {
      if (!by.opener.isConnected) return;
      const next = anchorOf(by.opener, by.from);
      setAnchor((current) => (sameAnchor(current, next) ? current : next));
    });
    for (let node: HTMLElement | null = by.opener; node !== null; node = node.parentElement)
      follow.observe(node);
    return () => follow.disconnect();
  }, [open, hung]);
  useLayoutEffect(() => {
    const shown = popover.current;
    const where = place.current;
    if (!open || anchor === null || shown === null || where === null) return;
    // The layout size, which the opening's scale does not change.
    const placed = popoverPlacement(
      anchor,
      { width: shown.offsetWidth, height: shown.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
      { side, gap, margin },
    );
    where.style.top = `${String(placed.top)}px`;
    where.style.left = `${String(placed.left)}px`;
    // It rises from the edge it hangs from.
    where.style.setProperty("--overlay-origin", popoverOrigin(placed, anchor.originX));
  }, [open, anchor, popover, side, gap, margin]);
  const at =
    anchor === null
      ? null
      : side === "below"
        ? { top: anchor.bottom + gap, left: anchor.left }
        : // Above, its height is not known until it shows; it starts at the opener's top and moves
          // before the first frame is painted.
          { top: anchor.top - gap, left: anchor.left };
  return { hang, at, place };
}
