/** Whether an element whose content overflows it as `overflow` says has room to go by `delta`. */
const hasRoom = (delta: number, overflow: string, at: number, end: number): boolean =>
  delta !== 0 &&
  (overflow === "auto" || overflow === "scroll") &&
  (delta < 0 ? at > 0 : at <= end - 1);

/** Whether a wheel scrolls `element` in either direction it turns. */
function scrolls({ deltaX, deltaY }: WheelEvent, element: Element): boolean {
  const { overflowX, overflowY } = getComputedStyle(element);
  return (
    hasRoom(deltaX, overflowX, element.scrollLeft, element.scrollWidth - element.clientWidth) ||
    hasRoom(deltaY, overflowY, element.scrollTop, element.scrollHeight - element.clientHeight)
  );
}

/**
 * Whether a wheel heard at `list` is the list's own, not one that a block inside it takes, such as
 * wide code. The browser gives a wheel whole, both its directions, to the first element from the
 * pointer outward that can go either way by it. So a swipe along wide code that also rises a little
 * moves the code, and the list not at all (pli_59064110).
 *
 * A trackpad's swipe can stay with the block it began on after the block has reached its end, and
 * the page is not told so. A wheel is read as the list's there.
 */
export function wheelIsLists(event: WheelEvent, list: Element): boolean {
  let element = event.target instanceof Element ? event.target : list;
  while (element !== list) {
    if (scrolls(event, element)) return false;
    // A target taken out of the page has no way up to the list.
    if (element.parentElement === null) return true;
    element = element.parentElement;
  }
  return true;
}
