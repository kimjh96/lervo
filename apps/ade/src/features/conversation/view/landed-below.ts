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
