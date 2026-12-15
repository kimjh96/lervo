/** The conversation's rows the browser lays out in and around the view, as it last reported them. */
export interface RowsInView {
  /** Watches the mounted row of `itemId` in the scroller `root`. */
  watch: (element: Element, itemId: string, root: Element | null) => void;
  /** The items of the rows the browser last reported in or around the view. */
  ids: () => Iterable<string>;
}

/**
 * How far around the view a row counts as in it: one view's height above and below, more than the
 * reader scrolls in one frame, so a row is reported before a scroll can bring it into view.
 */
const AROUND_VIEW = "100% 0px";

/**
 * The rows in and around the view, as the browser's intersection observer reports them after each
 * layout. It reads no layout itself, so asking for them in a scroll event forces no layout
 * while the reader scrolls. It holds only mounted rows: a row that unmounts leaves at once.
 */
export function rowsInView(): RowsInView {
  /** Each row the browser last reported around the view, with its item. */
  const near = new Map<Element, string>();
  const items = new WeakMap<Element, string>();
  let observer: IntersectionObserver | null = null;
  let root: Element | null = null;
  const reported = (entries: readonly IntersectionObserverEntry[]) => {
    for (const { target, isIntersecting } of entries) {
      const itemId = items.get(target);
      if (isIntersecting && target.isConnected && itemId !== undefined) near.set(target, itemId);
      else near.delete(target);
      if (!target.isConnected) observer?.unobserve(target);
    }
  };
  return {
    watch: (element, itemId, scroller) => {
      if (observer === null || scroller !== root) {
        observer?.disconnect();
        near.clear();
        root = scroller;
        observer = new IntersectionObserver(reported, { root, rootMargin: AROUND_VIEW });
      }
      items.set(element, itemId);
      // A row keeps its element when its item is replaced in place, such as the conversation's
      // first message taking the place of the work just sent.
      if (near.has(element)) near.set(element, itemId);
      observer.observe(element);
    },
    ids: () => {
      for (const element of near.keys()) if (!element.isConnected) near.delete(element);
      return near.values();
    },
  };
}
