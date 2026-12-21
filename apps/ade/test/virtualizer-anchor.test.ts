import { Virtualizer } from "@tanstack/react-virtual";
import { describe, expect, it } from "vitest";

const VIEW_PX = 900;
const ROW_PX = 72;

/**
 * A scroll element the virtualizer reads and writes: its range is the rows' total size, a write
 * stands at most at the range's end, and the scroll's event comes after the write, as a browser's
 * does (`settle`).
 */
function scroller(rows: () => number) {
  let heard: ((offset: number, scrolling: boolean) => void) | null = null;
  const element = {
    scrollTop: 0,
    clientHeight: VIEW_PX,
    get scrollHeight() {
      return rows() * ROW_PX;
    },
  };
  const write = (offset: number) => {
    element.scrollTop = Math.min(Math.max(offset, 0), element.scrollHeight - VIEW_PX);
  };
  return {
    element,
    write,
    settle: () => heard?.(element.scrollTop, false),
    observe: (report: (offset: number, scrolling: boolean) => void) => {
      heard = report;
      report(element.scrollTop, false);
      return () => {
        heard = null;
      };
    },
  };
}

describe("the virtualizer the conversation list stands on", () => {
  // The reader rests at the window's start, past which a change of size asked the scroll to stand
  // 0.89 px further than its range. A row the agent adds at the other end moves the reader's
  // offset by its height; the change left pending must move with it, or it is written in the
  // offsets before the row and moves the reader back by the row's height (pli_44027d38).
  it("keeps the reader's row when a row lands while a change is still pending at the range's end", () => {
    let count = 40;
    let keys = Array.from({ length: count }, (_, index) => `r${String(index)}`);
    const scroll = scroller(() => count);
    const options = () => ({
      count,
      getScrollElement: () => scroll.element as unknown as HTMLElement,
      estimateSize: () => ROW_PX,
      getItemKey: (index: number) => keys[index] ?? index,
      anchorTo: "end" as const,
      scrollEndThreshold: -1,
      observeElementRect: (
        _instance: Virtualizer<HTMLElement, Element>,
        report: (rect: { width: number; height: number }) => void,
      ) => {
        report({ width: 600, height: VIEW_PX });
        return () => undefined;
      },
      observeElementOffset: (
        _instance: Virtualizer<HTMLElement, Element>,
        report: (offset: number, scrolling: boolean) => void,
      ) => scroll.observe(report),
      scrollToFn: (offset: number, { adjustments = 0 }: { adjustments?: number }) =>
        scroll.write(offset + adjustments),
    });
    const virtualizer = new Virtualizer<HTMLElement, Element>(options());
    virtualizer._didMount();
    virtualizer._willUpdate();
    const start = count * ROW_PX - VIEW_PX;
    scroll.write(start);
    scroll.settle();
    virtualizer.applyScrollAdjustment(0.89);
    scroll.settle();
    expect(scroll.element.scrollTop).toBe(start);

    count += 1;
    keys = ["landed", ...keys];
    virtualizer.setOptions(options());
    virtualizer._willUpdate();
    scroll.settle();

    expect(scroll.element.scrollTop).toBe(start + ROW_PX);
  });
});
