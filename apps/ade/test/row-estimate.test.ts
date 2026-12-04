import { describe, expect, it } from "vitest";

import { estimatedRowHeight } from "../src/features/conversation/view/row-estimate";

const reply = (text: string) =>
  ({ kind: "agent_message", itemId: "i1", text }) as Parameters<typeof estimatedRowHeight>[0];

describe("a row's estimated height", () => {
  it("counts a code block and a table by their own rows, not as wrapped prose", () => {
    const code = [
      "```ts",
      ...Array.from({ length: 10 }, (_, line) => `const a${line} = 1;`),
      "```",
    ];
    // A padded block of ten lines in `type.mono` (13 px on 1.75), and the row's own padding.
    expect(estimatedRowHeight(reply(code.join("\n")))).toBeCloseTo(20 + 24 + 227.5);
    const table = ["| Step | Tool |", "|---|---|", "| 0 | Read |", "| 1 | Grep |"];
    // Three rendered rows; the rule row renders nothing.
    expect(estimatedRowHeight(reply(table.join("\n")))).toBe(20 + 90);
  });

  it("wraps prose at the column and leaves a gap between paragraphs", () => {
    expect(estimatedRowHeight(reply(`${"a".repeat(180)}\n\nShort.`))).toBe(20 + 50 + 12 + 25);
  });
});

describe("an item that shows nothing", () => {
  it("is estimated to keep no room", () => {
    expect(
      estimatedRowHeight({
        kind: "lervo_notice",
        itemId: "n1",
        createdAtMs: 1,
        state: "complete",
        code: "context_compacted",
        parameters: { trigger: "auto" },
      }),
    ).toBe(0);
  });
});
