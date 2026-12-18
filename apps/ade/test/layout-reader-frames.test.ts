// A wheel step returns what changed in height under the held row, read from its shapes before the
// step and in its painted frame (pli_f3e5b743).
import { describe, expect, it } from "vitest";

// @ts-expect-error The layout check helpers are a plain script without type declarations.
import { turn } from "../scripts/layout-reader-frames.mjs";

/**
 * A page whose step read is `read`: the watchers' installs pass no argument and get nothing back,
 * and the step's read is the evaluate handed the step and the rest.
 */
const pageReading = (read: Record<string, unknown>) => ({
  evaluate: (_run: unknown, argument?: unknown) =>
    Promise.resolve(argument === undefined ? undefined : read),
});

const shape = (height: number) => [
  ["row 3", { kind: "agent_message", height: 120 }],
  ["row 4", { kind: "agent_message", height }],
  ["padding", { kind: null, height: 0 }],
];

describe("turn", () => {
  it("returns the parts whose height changed under the held row", async () => {
    const after = await turn(
      pageReading({
        kept: true,
        moved: 23,
        scrolled: 60,
        shapes: { from: shape(351.8), to: shape(388.8) },
      }),
      60,
    );
    expect(after.below).toEqual([{ part: "row 4", kind: "agent_message", from: 351.8, to: 388.8 }]);
    expect(after).not.toHaveProperty("shapes");
  });

  it("returns below null when the step held no row", async () => {
    const after = await turn(pageReading({ kept: false, moved: null, shapes: null }), 60);
    expect(after.below).toBeNull();
  });
});
