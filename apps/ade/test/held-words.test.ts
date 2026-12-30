import { ANSWER_HELD, type ConversationItem, TURN_ENDED } from "@lervo/session-host-contract";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import {
  type HeldWords,
  heldWords,
  NONE_HELD,
  shownPlain,
  withFolded,
} from "../src/features/conversation/model/held-words";
import { repeatedMessages } from "../src/features/conversation/model/repeated-messages";
import { HeldMessage } from "../src/features/conversation/view/HeldMessage/HeldMessage";
import { ToolLinesProvider } from "../src/features/conversation/view/ToolLinesProvider/ToolLinesProvider";
import { everyMessage } from "./every-message";

const base = (itemId: string) => ({ itemId, createdAtMs: 1, state: "complete" as const });
const user = (id: string): ConversationItem => ({ ...base(id), kind: "user_message", text: id });
const says = (id: string, text = id): ConversationItem => ({
  ...base(id),
  kind: "agent_message",
  text,
});
const tool = (id: string): ConversationItem => ({
  ...base(id),
  kind: "tool_activity",
  tool: { name: "Bash", status: "succeeded", calls: 1 },
});
const mark = (id: string, code: string) =>
  ({ ...base(id), kind: "lervo_notice", code, parameters: {} }) as ConversationItem;
const held = (id: string) => mark(id, ANSWER_HELD);
const ended = (id: string) => mark(id, TURN_ENDED);
const peer = (id: string) =>
  ({ ...base(id), kind: "peer_message", from: "Yuna", text: id }) as ConversationItem;

const NONE: ReadonlySet<string> = new Set();
const linesOf = (items: ConversationItem[], plain = NONE): Record<string, string[]> => {
  const found: Record<string, string[]> = {};
  for (const [item, line] of heldWords(items, plain).lineOf) (found[line] ??= []).push(item);
  return found;
};

describe("the words after an answer a hook held (ADR-0985)", () => {
  it("folds them behind one line and leaves the answer and the tools", () => {
    const items = [
      user("u1"),
      says("before"),
      tool("t1"),
      says("answer"),
      held("h1"),
      tool("t2"),
      says("w1"),
      tool("t3"),
      says("w2"),
      ended("e1"),
    ];
    const found = heldWords(items, NONE);
    expect(linesOf(items)).toEqual({ w1: ["w1", "w2"] });
    expect(found.lines.get("w1")).toBe(2);
    // The line stands in the first message's row, so only the second takes no room.
    expect([...withFolded(new Set(["gone"]), found)]).toEqual(["gone", "w2"]);
  });

  it("keeps one line when a hook holds the turn again", () => {
    expect(
      linesOf([says("answer"), held("h1"), says("w1"), held("h2"), says("w2"), ended("e1")]),
    ).toEqual({ w1: ["w1", "w2"] });
  });

  it("folds nothing without a mark, or past the turn's end", () => {
    expect(heldWords([says("answer"), says("w1"), ended("e1")], NONE)).toBe(NONE_HELD);
    expect(linesOf([says("answer"), held("h1"), ended("e1"), says("next")])).toEqual({});
  });

  it("shows what follows the owner or a delivered message, which it answers", () => {
    expect(linesOf([says("answer"), held("h1"), says("w1"), user("u2"), says("reply")])).toEqual({
      w1: ["w1"],
    });
    expect(linesOf([says("answer"), held("h1"), peer("p1"), says("reply")])).toEqual({});
  });

  it("folds only the held session's words, and starts a line after another speaker", () => {
    expect(
      linesOf([
        says("a:answer"),
        held("a:h1"),
        says("a:w1"),
        says("b:other"),
        says("a:w2"),
        says("a:w3"),
        ended("a:e1"),
        says("a:next"),
      ]),
    ).toEqual({ "a:w1": ["a:w1"], "a:w2": ["a:w2", "a:w3"] });
  });

  it("leaves a message shown before the page with its mark arrived", () => {
    const page = [says("w2"), ended("e1")];
    const plain = shownPlain(page, heldWords(page, NONE));
    expect(linesOf([says("answer"), held("h1"), says("w1"), ...page], plain)).toEqual({
      w1: ["w1"],
    });
  });

  it("shows a report of several lines, and folds the closing lines on each side of it", () => {
    const report = "The run ended.\n\n- 40 of 40 passed.";
    const items = [
      says("answer"),
      held("h1"),
      says("w1"),
      says("w2", "  One line, with space around it.\n"),
      says("report", report),
      says("w3"),
      ended("e1"),
    ];
    expect(linesOf(items)).toEqual({ w1: ["w1", "w2"], w3: ["w3"] });
    expect(linesOf([says("answer"), held("h1"), says("report", report), ended("e1")])).toEqual({});
  });

  it("keeps the answer when the agent sends it again after the hold", () => {
    const items = [user("u1"), says("a1", "Done."), held("h1"), says("a2", "Done."), ended("e1")];
    expect(repeatedMessages(items).size).toBe(0);
    expect(linesOf(items)).toEqual({ a2: ["a2"] });
  });

  it("keeps the room of the line when a later message repeats its first", () => {
    const items = [says("answer"), held("h1"), says("w1", "Next."), says("w2", "Next.")];
    const over = repeatedMessages(items);
    expect([...over]).toEqual(["w1"]);
    expect([...withFolded(over, heldWords(items, NONE))]).toEqual(["w2"]);
  });
});

describe("the line of the words after a held answer", () => {
  const draw = (words: HeldWords, item: string, opened: string[]) => {
    const line = words.lineOf.get(item)!;
    const message: ReactNode = createElement(
      HeldMessage,
      { first: line === item, line, count: words.lines.get(line)! },
      item,
    );
    return renderToStaticMarkup(
      createElement(
        IntlProvider,
        { locale: "en", messages: everyMessage },
        createElement(ToolLinesProvider, { conversation: {}, opened }, message),
      ),
    );
  };
  const words = heldWords([says("answer"), held("h1"), says("w1"), says("w2")], NONE);

  it("says how many there are, as a button, and shows no words while closed", () => {
    const first = draw(words, "w1", []);
    expect(first).toContain("2 messages after the answer");
    expect(first).toContain('aria-expanded="false"');
    expect(first).not.toContain("w1");
    expect(draw(words, "w2", [])).not.toContain("w2");
  });

  it("opens every message at its own place", () => {
    expect(draw(words, "w1", ["w1"])).toContain("w1");
    const next = draw(words, "w2", ["w1"]);
    expect(next).toContain("w2");
    expect(next).not.toContain("<button");
  });
});
