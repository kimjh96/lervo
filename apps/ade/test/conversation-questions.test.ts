import type { Choices, ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import {
  answerRows,
  type ChoiceQuestion,
  questionThreads,
  spanOf,
} from "../src/features/conversation/model/question-fates";
import { roomView } from "../src/features/conversation/model/room";
import {
  answersOf,
  chose,
  choseOther,
  type Draft,
  EMPTY_PICK,
  laneOf,
} from "../src/features/conversation/model/questions";

const choices: Choices = {
  requestId: "req_1",
  questions: [
    {
      question: "Which color?",
      header: "Color",
      multiSelect: false,
      options: [
        { label: "Red", description: "" },
        { label: "Blue", description: "" },
      ],
    },
    {
      question: "Which sizes?",
      header: "",
      multiSelect: true,
      options: [
        { label: "S", description: "" },
        { label: "M", description: "" },
      ],
    },
  ],
};

function question(itemId: string, at = 1, withChoices = true): ConversationItem {
  return {
    kind: "question",
    itemId,
    createdAtMs: at,
    state: "complete",
    text: "Which color?",
    ...(withChoices ? { choices } : {}),
  };
}

function said(itemId: string, at = 2, text = "Blue"): ConversationItem {
  return { kind: "user_message", itemId, createdAtMs: at, state: "complete", text };
}

function reply(itemId: string, at = 2): ConversationItem {
  return { kind: "agent_message", itemId, createdAtMs: at, state: "complete", text: "Done." };
}

function notice(itemId: string, code: string): ConversationItem {
  return { kind: "lervo_notice", itemId, createdAtMs: 3, state: "complete", code, parameters: {} };
}

const draft = (picks: [number, Partial<typeof EMPTY_PICK>][]): Draft => ({
  step: 0,
  picks: new Map(picks.map(([index, pick]) => [index, { ...EMPTY_PICK, ...pick }])),
});

describe("questions with choices in one timeline", () => {
  it("names the lead's items and a joined agent's by their session", () => {
    expect(laneOf("i4")).toBe("");
    expect(laneOf("ses_arin:i4")).toBe("ses_arin");
  });

  it("waits while nothing of its session follows, in the order asked", () => {
    const threads = questionThreads(
      [question("ses_sena:i1", 1), said("i2"), question("i3", 5)],
      true,
    );
    expect(threads.waiting.map((each) => each.itemId)).toEqual(["ses_sena:i1", "i3"]);
    expect(threads.fates.get("i3")).toEqual({ kind: "waiting" });
    // A window short of the end cannot tell, so nothing waits.
    const short = questionThreads([question("i1")], false);
    expect(short.waiting).toEqual([]);
    expect(short.fates.get("i1")).toEqual({ kind: "unknown" });
    // A question without choices is the agent's text.
    expect(questionThreads([question("i1", 1, false)], true).fates.size).toBe(0);
  });

  it("reads the owner's next message in its session as the answer", () => {
    const threads = questionThreads([question("i1", 1_000), said("i2", 61_000)], true);
    expect(threads.fates.get("i1")).toEqual({
      kind: "answered",
      answerId: "i2",
      afterMs: 60_000,
      late: false,
    });
    expect(threads.answers.get("i2")?.late).toBe(false);
    expect(threads.waiting).toEqual([]);
  });

  it("makes an answer late when another session spoke between, and quotes the question", () => {
    const threads = questionThreads(
      [question("ses_yuna:i1"), reply("i2"), said("ses_yuna:i3", 7_200_001)],
      true,
    );
    expect(threads.fates.get("ses_yuna:i1")).toMatchObject({ kind: "answered", late: true });
    expect(threads.answers.get("ses_yuna:i3")?.question.itemId).toBe("ses_yuna:i1");
    // A Lervo line between them is no one speaking.
    const quiet = questionThreads([question("i1"), notice("i2", "room_joined"), said("i3")], true);
    expect(quiet.fates.get("i1")).toMatchObject({ kind: "answered", late: false });
  });

  it("answers a joined agent's question with the same words the lead got just before", () => {
    // Orin's case (pli_18e385d1): the timeline folds the second "Yes" as a copy of the first.
    const lead = {
      items: [question("a1", 1_000), said("a2", 2_000, "Yes")],
      hasEarlier: false,
      hasLater: false,
    };
    const yuna = {
      items: [question("b1", 1_500), said("b2", 11_000, "Yes")],
      hasEarlier: false,
      hasLater: false,
    };
    const view = roomView(lead, "agt_lead", [
      { agentId: "agt_yuna", sessionId: "ses_yuna", window: yuna },
    ]);
    expect(view.window.items.map((item) => item.itemId)).not.toContain("ses_yuna:b2");
    const threads = questionThreads(view.lanes, true, view.copies);
    expect(threads.waiting).toEqual([]);
    expect(threads.fates.get("ses_yuna:b1")).toMatchObject({ kind: "answered", answerId: "a2" });
    expect(threads.fates.get("a1")).toMatchObject({ kind: "answered", answerId: "a2" });
  });

  it("never makes an answer late by another session's copy of the same turn", () => {
    // Orin's case (pli_18e385d1): one message to the lead and Yuna, Yuna's copy stored 200 ms first.
    const lead = {
      items: [question("a1", 1_000), said("a2", 5_200, "Both")],
      hasEarlier: false,
      hasLater: false,
    };
    const yuna = { items: [said("b1", 5_000, "Both")], hasEarlier: false, hasLater: false };
    const view = roomView(lead, "agt_lead", [
      { agentId: "agt_yuna", sessionId: "ses_yuna", window: yuna },
    ]);
    const threads = questionThreads(view.lanes, true, view.copies);
    expect(threads.fates.get("a1")).toEqual({
      kind: "answered",
      answerId: "ses_yuna:b1",
      afterMs: 4_200,
      late: false,
    });
  });

  it("withdraws a question its agent went on from, and closes one its turn ended on", () => {
    expect(questionThreads([question("i1"), reply("i2")], true).fates.get("i1")).toEqual({
      kind: "withdrawn",
    });
    expect(
      questionThreads([question("i1"), notice("i2", "turn_stopped")], true).fates.get("i1"),
    ).toEqual({ kind: "closed" });
    // A line that ends no turn leaves it waiting.
    const waiting = questionThreads([question("i1"), notice("i2", "room_joined")], true);
    expect(waiting.waiting.map((each) => each.itemId)).toEqual(["i1"]);
  });
});

describe("the answers the card gathers", () => {
  it("sends every question's answer by its text, only once each has one", () => {
    expect(answersOf(choices, draft([[0, { labels: ["Blue"] }]]))).toBeNull();
    expect(
      answersOf(
        choices,
        draft([
          [0, { labels: ["Blue"] }],
          [1, { labels: ["M", "S"] }],
        ]),
      ),
    ).toEqual({ "Which color?": "Blue", "Which sizes?": "S, M" });
  });

  it("chooses one label, or several where the question allows them", () => {
    expect(chose({ ...EMPTY_PICK, labels: ["Red"] }, "Blue", false).labels).toEqual(["Blue"]);
    expect(chose({ ...EMPTY_PICK, labels: ["S"] }, "M", true).labels).toEqual(["S", "M"]);
    expect(chose({ ...EMPTY_PICK, labels: ["S", "M"] }, "S", true).labels).toEqual(["M"]);
  });

  it("answers in the owner's own words, alone or after the labels", () => {
    const own = choseOther({ ...EMPTY_PICK, labels: ["Red"] }, false, "Green, please");
    expect(own).toEqual({ labels: [], other: true, words: "Green, please" });
    // Choosing a label of one answer leaves the words unchosen but kept.
    expect(chose(own, "Red", false)).toEqual({
      labels: ["Red"],
      other: false,
      words: "Green, please",
    });
    const both = choseOther({ ...EMPTY_PICK, labels: ["S"] }, true, " XL ");
    expect(
      answersOf(
        choices,
        draft([
          [0, own],
          [1, both],
        ]),
      ),
    ).toEqual({ "Which color?": "Green, please", "Which sizes?": "S, XL" });
    // Empty words answer nothing.
    expect(answersOf(choices, draft([[0, { other: true, words: " " }]]))).toBeNull();
  });

  it("reads a chosen answer beside its questions, and a reply in other words as written", () => {
    const asked = question("i1") as ChoiceQuestion;
    expect(answerRows(asked, "Blue\nS, M")).toEqual([
      { asked: "Color", said: "Blue" },
      { asked: "Which sizes?", said: "S, M" },
    ]);
    expect(answerRows(asked, "Either is fine")).toBeNull();
  });

  it("reads a span in its largest unit", () => {
    expect(spanOf(59_999)).toEqual({ unit: "moment", count: 0 });
    expect(spanOf(7_200_000)).toEqual({ unit: "hour", count: 2 });
    expect(spanOf(90 * 60_000)).toEqual({ unit: "hour", count: 1 });
    expect(spanOf(3 * 86_400_000)).toEqual({ unit: "day", count: 3 });
  });
});
