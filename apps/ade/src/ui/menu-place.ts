// Where a menu hangs from its control so it stays in the window (ADE design system, "Overlay
// gaps"; the approved menu mockup, 2026-12-04): below the control, its leading edge at the
// control's, moved inward at the window's side, and capped in height at the window's edge so its
// rows scroll inside it. It opens above only when fewer than three rows fit below and more fit
// above.
import { sizes } from "../design/generated/sizes";

/** How far a menu hangs from its control (`space.4`). */
export const MENU_GAP = sizes.space["4"];
/** How close to the window's edge a menu may come (`space.8`). */
export const MENU_MARGIN = sizes.space["8"];
/** Below the control, at least this many rows must fit, or the menu opens above when more fit there. */
const ROWS_BELOW = 3;

/** The bounds of the control that opened a menu, in window coordinates. */
export interface MenuAnchor {
  readonly left: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
}

/** Where a menu's top-left corner goes, the most it may be tall, and whether it hangs above. */
export interface MenuPlacement {
  readonly top: number;
  readonly left: number;
  readonly maxHeight: number;
  readonly above: boolean;
}

/** The left edge of a surface `width` wide, moved inward so it stays `space.8` inside the window. */
export function insideWindow(left: number, width: number, viewWidth: number): number {
  return Math.max(MENU_MARGIN, Math.min(left, viewWidth - MENU_MARGIN - width));
}

/**
 * The placement of a menu of `size`, whose rows are `rowHeight` tall, opened from `anchor` in a
 * window of `view`.
 */
export function menuPlacement(
  anchor: MenuAnchor,
  size: { readonly width: number; readonly height: number; readonly rowHeight: number },
  view: { readonly width: number; readonly height: number },
): MenuPlacement {
  const roomBelow = view.height - MENU_MARGIN - (anchor.bottom + MENU_GAP);
  const roomAbove = anchor.top - MENU_GAP - MENU_MARGIN;
  const above = roomBelow < ROWS_BELOW * size.rowHeight && roomAbove > roomBelow;
  const maxHeight = Math.max(0, above ? roomAbove : roomBelow);
  const height = Math.min(size.height, maxHeight);
  const top = above ? anchor.top - MENU_GAP - height : anchor.bottom + MENU_GAP;
  return { top, left: insideWindow(anchor.left, size.width, view.width), maxHeight, above };
}

/**
 * Where a placed menu scales from (ADE motion, principle 13): the edge it hangs from, at its
 * control's leading edge, so a menu moved inward at the window's side still rises from its control
 * instead of its own corner. As a `transform-origin`, in the menu's own coordinates.
 */
export function menuOrigin(anchor: MenuAnchor, placed: MenuPlacement): string {
  return `${Math.max(0, anchor.left - placed.left)}px ${placed.above ? "100%" : "0"}`;
}

/**
 * Scrolls `list` so `row` shows with half a row to spare above and below, so the next row shows
 * under the edge's fade; a row already in view stays where it is.
 */
export function keepInView(list: HTMLElement, row: HTMLElement): void {
  const spare = row.offsetHeight / 2;
  const start = row.offsetTop - list.offsetTop - spare;
  const end = row.offsetTop - list.offsetTop + row.offsetHeight + spare;
  if (start < list.scrollTop) list.scrollTo({ top: start });
  else if (end > list.scrollTop + list.clientHeight)
    list.scrollTo({ top: end - list.clientHeight });
}
