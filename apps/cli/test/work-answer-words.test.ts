// pli_d1c21572: which kept answer a reader takes. Answers are kept per record and revision, and a
// record may be answered again; only its answerer's words at the revision the answer left are its.
import { describe, expect, it } from "vitest";

import { answerAt } from "../src/work-answer-words.js";
import type { WorkExchange } from "../src/work-words-store.js";

const kept = (revision: number, agentId: string, text: string, answer = true): WorkExchange => ({
  revision,
  cause: "answered",
  by: { agentId, workspaceId: "wsp_main" },
  at: "2026-12-08T09:00:00.000Z",
  text,
  ...(answer ? { answer: true as const } : {}),
});
const yuna = { kind: "agent", agentId: "agt_yuna", workspaceId: "wsp_main" } as const;

describe("the answer kept with a record (pli_d1c21572)", () => {
  it("takes its answerer's words at the revision the answer left", () => {
    expect(answerAt([kept(3, "agt_yuna", "Publish after #1494.")], 3, yuna)).toBe(
      "Publish after #1494.",
    );
  });

  // Orin, #1505 (A2): a second answer whose words were not kept is not said with the first's.
  it("says nothing for an answer at another revision", () => {
    expect(answerAt([kept(3, "agt_yuna", "Publish after #1494.")], 5, yuna)).toBeNull();
  });

  // Words another agent kept at that revision, such as those of an answer whose write started over
  // and changed nothing, are not this answer's.
  it("says nothing for words another agent kept at that revision", () => {
    expect(answerAt([kept(3, "agt_juno", "Tag it first.")], 3, yuna)).toBeNull();
  });

  it("takes neither a turn's words nor words for an owner's answer", () => {
    expect(answerAt([kept(3, "agt_yuna", "On to the release.", false)], 3, yuna)).toBeNull();
    expect(answerAt([kept(3, "agt_yuna", "Publish.")], 3, { kind: "owner" })).toBeNull();
  });

  it("takes the newest when the same answer was kept again", () => {
    const exchanges = [kept(3, "agt_yuna", "First."), kept(3, "agt_yuna", "Second.")];
    expect(answerAt(exchanges, 3, yuna)).toBe("Second.");
  });
});
