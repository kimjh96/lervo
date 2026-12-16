/** How far above its end the view still stands at the end: a scroll can rest on a fraction. */
export const AT_END_PX = 1;

/** A row's place in the list, counted from the list's end. */
interface RowPlace {
  readonly start: number;
  readonly end: number;
}

/**
 * Whether a row that changed height moves the reader unless the list adjusts their scroll by the
 * change. The list counts from its end, as its scroll does (`offset`), so a row changes what the
 * reader sees when it lies below the view's top. A row the reader `pressed` a line open or closed
 * in keeps its top wherever it stands, the end included, so the line stays under their pointer and
 * its space opens below it. Otherwise, a row reaching below the view keeps the part they read: it
 * grows below them. A row inside the view keeps its top. A row whose bottom stands in the view and
 * whose top is above it keeps its bottom, which they read. At the end, nothing else adjusts, so a
 * growing reply and a row that lands keep the view there.
 */
export function keepsReader(
  row: RowPlace,
  offset: number,
  viewHeight: number,
  pressed: boolean,
): boolean {
  if (pressed) return true;
  if (offset <= AT_END_PX) return false;
  return row.start < offset || row.end <= offset + viewHeight;
}

/**
 * How many of the newest items landed after `left`, the newest item when the reader left the end.
 * They stand below the reader, so the list estimates them at 0 px until they mount and are
 * measured. An item the window no longer holds counts none, as no row then stands below.
 */
export function landedBelow(
  items: readonly { readonly itemId: string }[],
  left: string | null,
): number {
  if (left === null) return 0;
  const at = items.findIndex((item) => item.itemId === left);
  return at === -1 ? 0 : items.length - 1 - at;
}
