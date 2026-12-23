import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { useMeasuredAbove } from "../src/features/conversation/view/measure-above";

const WIDTH = 1200;
const ROWS = [
  { index: 0, key: "reply" },
  { index: 1, key: "next" },
];

/** Two mounted rows at the live end, before the list has settled there. */
function twoRows(live = true) {
  const texts = ["reply", "next"];
  const measureNow = vi.fn<(index: number) => void>();
  const made: ReturnType<typeof useMeasuredAbove>[] = [];
  const List = () => {
    made.push(
      useMeasuredAbove(
        live,
        WIDTH,
        ROWS.length,
        (index) => ROWS[index]?.key ?? index,
        (index) => texts[index] ?? "",
        measureNow,
        () => false,
      ),
    );
    return null;
  };
  renderToStaticMarkup(createElement(List));
  const [above] = made;
  if (above === undefined) throw new Error("The list did not render.");
  return { above, texts, measureNow };
}

describe("useMeasuredAbove", () => {
  it("measures a mounted row once, with the commit that changed it", () => {
    const { above, texts, measureNow } = twoRows();
    above.measured(0);
    above.measured(1);
    above.committed(null, ROWS, 0);
    expect(measureNow).not.toHaveBeenCalled();

    texts[1] = "next, under its speaker's name";
    above.committed(null, ROWS, 0);
    above.committed(null, ROWS, 0);
    expect(measureNow.mock.calls).toEqual([[1]]);
  });

  it("measures a row again that unmounted after a commit changed it", () => {
    const { above, texts } = twoRows(false);
    const heights = new Map(ROWS.map(({ key }) => [key, 26]));
    // The view stands on a third row, below both.
    const aside = () => above.rangeExtractor({ startIndex: 2, endIndex: 2, overscan: 0, count: 3 });
    above.measured(0);
    above.measured(1);
    above.committed(heights, ROWS, 2);
    expect(aside()).not.toContain(1);

    texts[1] = "next, under its speaker's name";
    above.committed(heights, ROWS, 2);
    expect(aside()).not.toContain(1);
    above.committed(heights, [], 2);
    expect(aside()).toContain(1);
    expect(aside()).not.toContain(0);
  });

  it("leaves a mounted row that was never measured to the browser", () => {
    const { above, texts, measureNow } = twoRows();
    above.measured(0);
    texts[1] = "next, under its speaker's name";
    above.committed(null, ROWS, 0);
    expect(measureNow).not.toHaveBeenCalled();
  });
});
