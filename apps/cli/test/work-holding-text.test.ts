import { describe, expect, it } from "vitest";

import { holdingText } from "../src/work-holding-text.js";

const agent = (agentId: string) => ({ kind: "agent", agentId, workspaceId: "wsp_room" }) as const;
const [orin, bora] = [agent("agt_orin"), agent("agt_bora")];
const nameOf = (party: { readonly kind: string; readonly agentId?: string }) =>
  party.agentId === "agt_orin" ? "Orin" : party.agentId === "agt_bora" ? "Bora" : "the owner";

describe("holding text (pli_b62c4560)", () => {
  it("names the reviewer whose problem a handed review still carries", () => {
    const review = "pli_f44bb05a95576965895ce555";
    expect(
      holdingText(
        [{ itemId: review, by: orin, holds: "problem", commit: "174156af1", with: bora }],
        nameOf,
      ),
    ).toEqual([
      `Orin's last word is a problem on 174156af1 (review ${review}, handed on to Bora); it holds until Orin approves this commit`,
    ]);
  });

  it("says what each other kind of word holds", () => {
    const words = holdingText(
      [
        { itemId: "pli_1", by: bora, holds: "open", commit: null, with: null },
        { itemId: "pli_2", by: bora, holds: "other", commit: null, with: null },
        { itemId: "pli_3", by: orin, holds: "own", commit: "abc", with: null },
        { itemId: "pli_4", by: orin, holds: "gone", commit: "abc", with: null },
      ],
      nameOf,
    );
    expect(words).toEqual([
      "Bora has not given a verdict on review pli_1 yet",
      "Bora last approved an earlier result, not this commit (review pli_2)",
      "Orin's word is on its own work (review pli_3); another reviewer must approve this commit",
      "Orin is gone (review pli_4); another reviewer's approval of this commit stands for it",
    ]);
  });
});
