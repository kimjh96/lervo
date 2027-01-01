// How large an element and the margins beside it are laid out, which the moves of a space read
// (`space.ts`; ADE motion, "Space"). It reads the page and moves nothing.

/** Which size of an element its space is: its height, or its width inside a line of controls. */
export type SpaceAxis = "block" | "inline";

/** The edges beside an element's content on an axis, which a content box leaves out of its size. */
const EDGES = {
  block: ["paddingTop", "paddingBottom", "borderTopWidth", "borderBottomWidth"],
  inline: ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"],
} as const;

/**
 * An element's size on an axis, as laid out now, including a running animation's value, but not the
 * scale it is drawn at. A space takes the laid-out size: read as drawn, a reply field in a view that
 * still rose from 0.98 was 45.08 px instead of 46, and moved to its own height for nothing
 * (pli_3802d98e). An element without a laid-out size of its own, such as one inside a line of text,
 * has only the one it is drawn at.
 */
export function sizeOf(element: Element, axis: SpaceAxis): number {
  const box = element.getBoundingClientRect();
  const drawn = axis === "block" ? box.height : box.width;
  // An element that is not displayed still answers with the size its styles ask for.
  if (drawn === 0) return 0;
  const style = getComputedStyle(element);
  const size = Number.parseFloat(axis === "block" ? style.height : style.width);
  if (Number.isNaN(size)) return drawn;
  if (style.boxSizing === "border-box") return size;
  return EDGES[axis].reduce((sum, edge) => sum + (Number.parseFloat(style[edge]) || 0), size);
}

/** The space before and after an element on an axis. */
export type Margins = readonly [number, number];

/** An element's margins on an axis, start then end, as laid out now. */
export function marginsOf(element: Element, axis: SpaceAxis): Margins {
  const style = getComputedStyle(element);
  return axis === "block"
    ? [Number.parseFloat(style.marginBlockStart) || 0, Number.parseFloat(style.marginBlockEnd) || 0]
    : [
        Number.parseFloat(style.marginInlineStart) || 0,
        Number.parseFloat(style.marginInlineEnd) || 0,
      ];
}

const NO_MARGINS: Margins = [0, 0];

/** Whether an element takes a place in its parent's flow, so the parent's gap stands beside it. */
function laidOut(element: Element): boolean {
  const style = getComputedStyle(element);
  return style.display !== "none" && style.position !== "absolute" && style.position !== "fixed";
}

/**
 * The margins of a closed place: minus the gap its parent's flex or grid layout puts beside it, so
 * a gap that comes and goes with a child opens and closes with the child's space instead of
 * jumping in the frame where the child joins or leaves (ADE motion, rule 4). The gap stands before
 * the place when an item lays out before it, and otherwise after it.
 */
export function closedMargins(element: Element, axis: SpaceAxis): Margins {
  const parent = element.parentElement;
  if (parent === null) return NO_MARGINS;
  const style = getComputedStyle(parent);
  const flex = style.display.endsWith("flex");
  if (flex && style.flexDirection.startsWith("row") !== (axis === "inline")) return NO_MARGINS;
  // A grid's rows stand in a column, as a block place's space moves.
  if (!flex && !(style.display.endsWith("grid") && axis === "block")) return NO_MARGINS;
  const gap = Number.parseFloat(axis === "inline" ? style.columnGap : style.rowGap) || 0;
  if (gap === 0) return NO_MARGINS;
  const siblings = [...parent.children].filter((child) => child === element || laidOut(child));
  const index = siblings.indexOf(element);
  if (index > 0) return [-gap, 0];
  return index >= 0 && index < siblings.length - 1 ? [0, -gap] : NO_MARGINS;
}
