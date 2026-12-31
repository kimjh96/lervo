import {
  ANSWER_HELD,
  type ConversationItem,
  type ConversationPageMessage,
} from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { withLivePage, withSavedPage } from "../src/features/conversation/model/live-page";
import { rowOf } from "../src/features/conversation/model/row-names";

/** What each item of a page says, in order; the session host names it by its place. */
type Said = readonly (string | { readonly text: string; readonly at: number })[];

const item = (said: Said[number], place: number): ConversationItem => ({
  kind: "agent_message",
  itemId: `item_${place}`,
  createdAtMs: typeof said === "string" ? 1_000 + said.charCodeAt(0) : said.at,
  state: "complete",
  text: typeof said === "string" ? said : said.text,
});

const page = (said: Said): ConversationPageMessage => ({
  kind: "conversation.page",
  requestId: "req_1",
  sessionId: "ses_1",
  items: said.map(item),
  hasEarlier: false,
  hasLater: false,
});

/** The live page `live` over the saved rows `saved`: what shows, in whose rows, and what arrives. */
const landed = (saved: Said, live: Said, watches = true) => {
  const before = withSavedPage(page(saved));
  const { window, added = [] } = withLivePage(before, page(live), "saved", watches);
  const texts = new Map(before.items.map((held) => [rowOf(held), "text" in held && held.text]));
  return {
    shows: window.items.map((held) => "text" in held && held.text),
    // The text the row of each item showed before, or null for a row of its own.
    rows: window.items.map((held) => texts.get(rowOf(held)) ?? null),
    names: window.items.map(rowOf),
    added,
  };
};

describe("a live page over saved rows that lack some of its own (pli_c8d06525)", () => {
  it("keeps each message in its row and lets the others arrive", () => {
    const { shows, rows, names, added } = landed(["a", "b", "e"], ["a", "b", "c", "d", "e", "f"]);
    expect(shows).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(rows).toEqual(["a", "b", null, null, "e", null]);
    expect(added).toEqual(["item_2", "item_3", "item_5"]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("shows what the page holds, each once, when saved rows are gone from it", () => {
    const { shows, rows, added } = landed(["a", "x", "b", "y"], ["a", "b", "c"]);
    expect(shows).toEqual(["a", "b", "c"]);
    expect(rows).toEqual(["a", "b", null]);
    expect(added).toEqual(["item_2"]);
  });

  it("keeps the row of a message that says something else at the same moment", () => {
    const moment = { text: "b", at: 5 };
    const { shows, rows, added } = landed(["a", moment, "c"], ["a", { ...moment, text: "B" }, "c"]);
    expect(shows).toEqual(["a", "B", "c"]);
    expect(rows).toEqual(["a", "b", "c"]);
    expect(added).toEqual([]);
  });

  it("keeps the longest run of rows when the same words come again", () => {
    const said = (text: string, at: number) => ({ text, at });
    const saved = [said("ok", 1), said("a", 2), said("b", 3), said("ok", 4)];
    const live = [said("ok", 14), said("ok", 11), said("a", 12), said("b", 13), said("ok", 15)];
    // Either of the first two may take the first row: the run is as long.
    expect(landed(saved, live).rows.slice(2)).toEqual(["a", "b", "ok"]);
  });

  it("gives a saved row to one message, when two say the same", () => {
    const { rows, names, added } = landed(["a", "ok"], ["a", "ok", "ok"]);
    expect(rows).toEqual(["a", "ok", null]);
    expect(new Set(names).size).toBe(names.length);
    expect(added).toEqual(["item_2"]);
  });

  it("gives no row to an item of another kind at the same moment", () => {
    const saved = withSavedPage(
      page([
        { text: "a", at: 1 },
        { text: "b", at: 2 },
      ]),
    );
    const live = page([
      { text: "a", at: 1 },
      { text: "b", at: 2 },
    ]);
    const [first, last] = live.items;
    if (first === undefined || last === undefined) throw new Error("two items");
    const asked = { ...last, kind: "user_message" as const, text: "c" };
    const { window } = withLivePage(saved, { ...live, items: [first, asked] }, "saved", true);
    expect(window.items.map(rowOf)).toEqual(["saved:item_0", "item_1"]);
  });

  it("still tells that the conversation has earlier messages", () => {
    const earlier = (said: Said) => ({ ...page(said), hasEarlier: true });
    const saved = withSavedPage(earlier(["a", "c"]));
    expect(saved.hasEarlier).toBe(true);
    const { window } = withLivePage(saved, earlier(["a", "b", "c"]), "saved", true);
    expect(window.hasEarlier).toBe(true);
  });

  it("brings no row for a line still being written after a held answer, until it has one", () => {
    const hold = {
      kind: "lervo_notice",
      itemId: "item_1",
      createdAtMs: 2,
      code: ANSWER_HELD,
      parameters: {},
    } as ConversationItem;
    const written = (text: string) =>
      ({ ...item(text, 2), state: "streaming" }) as ConversationItem;
    const added = (text: string) =>
      withLivePage(
        withSavedPage(page(["a"])),
        { ...page([]), items: [item("a", 0), hold, written(text)] },
        "saved",
        true,
      ).added;
    expect(added("One line")).not.toContain("item_2");
    expect(added("One line\nand another")).toContain("item_2");
  });

  it("lets nothing arrive above the first saved row, before a person watches, or without a shared row", () => {
    expect(landed(["b", "c"], ["a", "b", "c"]).added).toEqual([]);
    expect(landed(["a", "c"], ["a", "b", "c"], false).added).toEqual([]);
    const other = landed(["a", "b"], ["x", "y"]);
    expect(other.added).toEqual([]);
    expect(other.shows).toEqual(["x", "y"]);
  });
});
