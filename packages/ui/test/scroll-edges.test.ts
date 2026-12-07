import { describe, expect, it } from "vitest";

import { scrollEdges } from "../src/scroll/scroll-edges";

describe("the sidebar list's scroll edges", () => {
  const list = { clientHeight: 400, scrollHeight: 1000 };

  it("fades only the bottom edge at the top of a list with more rows below", () => {
    expect(scrollEdges({ ...list, scrollTop: 0 })).toEqual({ above: false, below: true });
  });

  it("fades both edges in the middle", () => {
    expect(scrollEdges({ ...list, scrollTop: 300 })).toEqual({ above: true, below: true });
  });

  it("fades only the top edge at the end, despite a fractional offset", () => {
    expect(scrollEdges({ ...list, scrollTop: 599.5 })).toEqual({ above: true, below: false });
  });

  it("fades nothing when every row fits", () => {
    expect(scrollEdges({ scrollTop: 0, clientHeight: 400, scrollHeight: 400 })).toEqual({
      above: false,
      below: false,
    });
  });
});
