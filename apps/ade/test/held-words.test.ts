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
import { appendLive, growLive } from "../src/features/conversation/model/live-append";
import { repeatedMessages } from "../src/features/conversation/model/repeated-messages";
import { roomView } from "../src/features/conversation/model/room";
import { hasRow } from "../src/features/conversation/model/row-begins";
import {
  type ConversationWindow,
  emptyWindow,
  settled,
} from "../src/features/conversation/model/window";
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

  it("starts a new line after a message that already shows", () => {
    const items = [says("answer"), held("h1"), says("w1"), says("w2"), says("w3"), ended("e1")];
    expect(linesOf(items, new Set(["w2"]))).toEqual({ w1: ["w1"], w3: ["w3"] });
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
    // As it arrives live, the report has shown already when the closing line comes.
    expect(linesOf(items, new Set(["report"]))).toEqual({ w1: ["w1", "w2"], w3: ["w3"] });
  });

  it("keeps the answer when the agent sends it again after the hold", () => {
    const items = [user("u1"), says("a1", "Done."), held("h1"), says("a2", "Done."), ended("e1")];
    expect(repeatedMessages(items).size).toBe(0);
    expect(linesOf(items)).toEqual({ a2: ["a2"] });
  });

  it("folds an answer of several lines sent again word for word, unless it already showed", () => {
    const answer = "Done.\n\n- 40 of 40 passed.";
    const items = [says("a1", answer), held("h1"), says("a2", `${answer}\n`), ended("e1")];
    expect(linesOf(items)).toEqual({ a2: ["a2"] });
    expect(linesOf(items, new Set(["a2"]))).toEqual({});
    // A second hold marks the report as an answer too, which may come again as well.
    const report = "One more.\n\n- It is closed.";
    expect(
      linesOf([says("a1", answer), held("h1"), says("r1", report), held("h2"), says("r2", report)]),
    ).toEqual({ r2: ["r2"] });
  });

  it("keeps the room of the line when a later message repeats its first", () => {
    const items = [says("answer"), held("h1"), says("w1", "Next."), says("w2", "Next.")];
    const over = repeatedMessages(items);
    expect([...over]).toEqual(["w1"]);
    expect([...withFolded(over, heldWords(items, NONE))]).toEqual(["w2"]);
  });
});

describe("a line still being written after a held answer", () => {
  const writing = (id: string, text: string): ConversationItem => ({
    ...base(id),
    kind: "agent_message",
    state: "streaming",
    text,
  });
  const windowOf = (...items: ConversationItem[]): ConversationWindow => ({
    ...emptyWindow,
    items,
  });
  const write = (window: ConversationWindow, id: string, ...parts: string[]) => {
    let shown = { window, added: [] as readonly string[] };
    const arrived: string[][] = [];
    for (const part of parts) {
      shown = growLive(shown.window, NONE, new Map([[id, part]]), true);
      arrived.push([...shown.added]);
    }
    return { window: shown.window, arrived };
  };
  const rows = (window: ConversationWindow) =>
    roomView(window, "agt_lead", []).window.items.map((item) => item.itemId);

  it("has no row until its second line has a letter, and arrives with all it has then", () => {
    const start = windowOf(says("answer"), held("h1"), writing("w1", ""));
    const first = write(start, "w1", "The run", " ended.", "\n\n");
    expect(rows(first.window)).toEqual(["answer", "h1"]);
    expect(first.arrived).toEqual([[], [], []]);
    const second = write(first.window, "w1", "- 40", " of 40 passed.");
    expect(second.arrived).toEqual([["w1"], []]);
    expect(rows(second.window)).toEqual(["answer", "h1", "w1"]);
    expect(second.window.items.at(-1)).toMatchObject({ text: "The run ended.\n\n- 40" });
    expect(settled(second.window).items.at(-1)).toMatchObject({
      text: "The run ended.\n\n- 40 of 40 passed.",
    });
  });

  /**
   * What the message does, each time that changes, while it is written by letters. As in the view, a
   * message that showed never folds (`useHeldWords`).
   */
  const seenWriting = (window: ConversationWindow, text: string, whole = text): string[] => {
    const seen: string[] = [];
    let plain = NONE;
    const note = (now: ConversationWindow) => {
      const { items } = roomView(settled(now), "agt_lead", []).window;
      const words = heldWords(items, plain);
      plain = shownPlain(items, words);
      const { lineOf } = words;
      const own = items.some((item) => item.itemId === "w1");
      const state = own ? (lineOf.has("w1") ? "folded" : "shown") : "no row";
      if (seen.at(-1) !== state) seen.push(state);
    };
    let now = appendLive(window, NONE, [writing("w1", "")]).window;
    for (const letter of text) {
      now = growLive(now, NONE, new Map([["w1", letter]]), true).window;
      note(now);
    }
    note(appendLive(now, NONE, [says("w1", whole)]).window);
    return seen;
  };
  const ANSWER = "Done.\n\n- 40 of 40 passed.\n- It is closed.";

  it("shows a held answer of several lines once when it is written again", () => {
    const start = windowOf(user("u1"), says("answer", ANSWER), held("h1"));
    expect(seenWriting(start, ANSWER)).toEqual(["no row", "folded"]);
    expect(seenWriting(start, `\n${ANSWER}\n\n`)).toEqual(["no row", "folded"]);
    const report = "One more.\n\n- It ended.";
    const again = windowOf(...start.items, says("r1", report), held("h2"), says("w0"));
    for (const text of [ANSWER, report])
      expect(seenWriting(again, text)).toEqual(["no row", "folded"]);
    // The mark stands after the owner's message, and the answer before it.
    const late = windowOf(says("answer", ANSWER), user("u1"), held("h1"));
    expect(seenWriting(late, ANSWER)).toEqual(["no row", "folded"]);
  });

  it("shows a message that begins as the held answer once it says something else", () => {
    const start = windowOf(user("u1"), says("answer", ANSWER), held("h1"));
    expect(seenWriting(start, `${ANSWER}\n- One more.`)).toEqual(["no row", "shown"]);
    expect(seenWriting(start, "Done.\n\n- 41 of 41 passed.")).toEqual(["no row", "shown"]);
    // One that was cut short says less than the answer did, so it is no repeat of it.
    expect(seenWriting(start, "Done.\n\n- 40 of")).toEqual(["no row", "shown"]);
    const next = windowOf(...start.items, ended("e1"));
    expect(seenWriting(next, ANSWER)).toEqual(["shown"]);
  });

  it("waits on a repeat of the held answer alone, not of what the agent said before it", () => {
    const before = "I read the test.\n\n- It reads the clock.";
    const start = windowOf(user("u1"), says("m1", before), says("answer", ANSWER), held("h1"));
    const rowsWith = (text: string) => hasRow([...start.items, writing("w1", text)], 4);
    expect(rowsWith(before)).toBe(true);
    expect(rowsWith(ANSWER)).toBe(false);
  });

  it("joins the line once it ends as one", () => {
    const start = windowOf(says("answer"), held("h1"), writing("w1", ""));
    const { window } = write(start, "w1", "The record", " is closed.");
    const whole = appendLive(window, NONE, [says("w1", "The record is closed.")]);
    expect(whole.added).toEqual(["w1"]);
    expect(linesOf([...roomView(whole.window, "agt_lead", []).window.items])).toEqual({
      w1: ["w1"],
    });
  });

  it("stays without a row while another item arrives, and in a room", () => {
    const start = windowOf(says("answer"), held("h1"), writing("w1", ""));
    const { window } = write(start, "w1", "The record", " is");
    const joined = appendLive(window, NONE, [tool("t1")]);
    expect(rows(joined.window)).toEqual(["answer", "h1", "t1"]);
    const room = roomView(emptyWindow, "agt_lead", [
      { agentId: "agt_mate", sessionId: "s", window },
    ]);
    expect(room.window.items.map((item) => item.itemId)).toEqual(["s:answer", "s:h1"]);
  });

  it("grows beside the rows, and leaves the rest of the window as it was", () => {
    const start = {
      ...windowOf(says("answer"), held("h1"), writing("w1", ""), writing("w2", "")),
      hasEarlier: true,
    };
    const first = write(start, "w1", "The");
    expect(first.window.hasEarlier).toBe(true);
    const more = write(write(first.window, "w1", " run").window, "w2", "One", " line");
    expect(write(first.window, "w1", " run").window.items).toBe(first.window.items);
    const second = write(more.window, "w1", "\nended.");
    expect(second.window).toMatchObject({ hasEarlier: true, grown: { w2: "One line" } });
    expect(second.window.grown).not.toHaveProperty("w1");
    expect(roomView(second.window, "agt_lead", []).window.hasEarlier).toBe(true);
  });

  it("holds back no other item, and nothing after a notice that is no hold", () => {
    const running = { ...tool("t1"), state: "streaming" } as ConversationItem;
    expect(rows(windowOf(says("answer"), held("h1"), running))).toContain("t1");
    const items = [says("a1"), mark("n1", "context_compacted"), writing("w1", "The run")];
    expect(rows(windowOf(...items))).toContain("w1");
    const past = [says("answer"), held("h1"), mark("n1", "context_compacted")];
    expect(rows(windowOf(...past, writing("w1", "The run")))).not.toContain("w1");
  });

  it("has its row at its first words in any other turn", () => {
    const next = [says("answer"), held("h1"), ended("e1"), writing("w1", "")];
    const asked = [says("answer"), held("h1"), user("u2"), writing("w1", "")];
    const told = [says("answer"), held("h1"), peer("p1"), writing("w1", "")];
    for (const items of [[says("a1"), writing("w1", "")], next, asked, told]) {
      const { window, arrived } = write(windowOf(...items), "w1", "The run");
      expect(arrived).toEqual([["w1"]]);
      expect(rows(window)).toContain("w1");
    }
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
