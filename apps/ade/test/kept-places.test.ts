// Where lines stand in an open conversation (Lervo ADE rooms, "A line that comes late" and "The
// person's own message"): a line shown stays, and one that comes goes under the last, whatever its
// time.
import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { DrawnLines } from "../src/features/conversation/model/drawn-lines";
import { outgoingRows, passedReplies } from "../src/features/conversation/model/outgoing-rows";
import { KeptPlaces } from "../src/features/conversation/model/kept-places";
import { ReplyOutbox } from "../src/features/conversation/model/reply-outbox";
import type { Carrier } from "../src/features/conversation/model/reply-sending";
import { recordedSender, roomView } from "../src/features/conversation/model/room";
import { rowOf } from "../src/features/conversation/model/row-names";
import { WaitingLines } from "../src/features/conversation/model/waiting-lines";
import { noImages, storedDrafts } from "./stored-drafts";

const LEAD = "agt_lead";
const SENT_AT = 10_000;

const base = (itemId: string, createdAtMs: number) =>
  ({ itemId, createdAtMs, state: "complete" }) as const;
const own = (itemId: string, text: string, at: number): ConversationItem => ({
  ...base(itemId, at),
  kind: "user_message",
  text,
});
const says = (itemId: string, at: number): ConversationItem => ({
  ...base(itemId, at),
  kind: "agent_message",
  text: itemId,
});

/**
 * An open conversation whose sessions a test fills, drawn as `useTimeline` and `useOutgoing` do.
 * `rows` names what the list shows, first to last: a sent message by its words in brackets while it
 * is on its way, every other line by its item. `keys` names the rows the list knows them by.
 */
function conversation() {
  const waits: (() => void)[] = [];
  let now = SENT_AT;
  /** What each message waits for before its agent has it. */
  let way = Promise.resolve();
  const outbox = new ReplyOutbox(storedDrafts(), undefined, {
    now: () => now,
    after: (run) => void waits.push(run),
  });
  /** Whom a message goes to, when it names agents. */
  let mentioned: string[] = [];
  const send: Carrier["send"] = (_text, _images, _numbering, handing) => {
    if (mentioned.length > 0) handing.to(mentioned);
    return way;
  };
  outbox.connect({ send, check: undefined });
  const lanes: Record<string, ConversationItem[]> = { [LEAD]: [] };
  const [named, drawn] = [new WeakMap(), new DrawnLines()];
  let waiting = new WaitingLines();
  let places = new KeptPlaces();
  /** The items a page brought; every other one came live. */
  const read = new Set<string>();
  let reaches = true;
  /** The sessions whose history before the lines given here is not read yet. */
  const unread = new Set<string>();
  /** The agents whose sessions have more to read after what their lanes hold. */
  const behind = new Set<string>();
  const windowOf = (agentId: string) => ({
    items: [...(lanes[agentId] ?? [])],
    hasEarlier: unread.has(agentId),
    hasLater: behind.has(agentId),
  });
  const draw = () => {
    const { replies: sent, rows } = outbox.store.getState();
    const lead = windowOf(LEAD);
    const members = Object.keys(lanes)
      .filter((agentId) => agentId !== LEAD)
      .map((agentId) => ({ agentId, sessionId: agentId, window: windowOf(agentId) }));
    const passed = passedReplies(sent, [{ window: lead }, ...members]);
    const replies = sent.filter((reply) => !passed.includes(reply));
    places.takes({
      replies,
      rows,
      shows: reaches,
      cameLive: (itemId) => !read.has(itemId.replace(/^.*:/u, "")),
    });
    const view = roomView(lead, LEAD, members, recordedSender, named, drawn, waiting, places);
    const keyed = view.sentRows;
    const pending = (
      reaches && !view.window.hasLater ? outgoingRows(replies, view.landed) : []
    ).filter(({ itemId }) => !view.standing.has(itemId));
    const items = [...view.window.items, ...pending];
    outbox.land(view.landed);
    return {
      rows: items.map((item) =>
        item.itemId.startsWith("sending_") && item.kind === "user_message"
          ? `[${item.text}]`
          : item.itemId.replace(/^.*:/u, ""),
      ),
      words: items.map((item) => ("text" in item ? item.text : item.itemId)),
      keys: items.map(({ itemId }) => keyed.get(itemId) ?? itemId),
    };
  };
  return {
    draw,
    says: (agentId: string, item: ConversationItem) => {
      const lane = (lanes[agentId] ?? []).filter(({ itemId }) => itemId !== item.itemId);
      lanes[agentId] = [...lane, item].toSorted((a, b) => a.createdAtMs - b.createdAtMs);
    },
    /** A page of the session's history brings `item`, which the saved rows lacked. */
    reads(agentId: string, item: ConversationItem) {
      read.add(item.itemId);
      this.says(agentId, item);
    },
    /** Another agent's lane fell behind its session, which has more to read. */
    fallsBehind: (agentId: string) => void behind.add(agentId),
    /** Whether the list reaches the live end; otherwise it shows history. */
    reaches: (end: boolean) => void (reaches = end),
    /** Keeps the messages sent from now on their way, until the answer gives them at a time. */
    slows() {
      let give = () => {};
      way = new Promise((resolve) => (give = resolve));
      return async (atMs: number) => {
        now = atMs;
        give();
        await new Promise((resolve) => setTimeout(resolve));
      };
    },
    /** Sends a message; its answer comes at once, and its copy when the test says. */
    async sends(words: string, ...to: string[]) {
      mentioned = to;
      outbox.post({
        key: `sending_${words}`,
        text: words,
        marks: [],
        card: { words, images: [], files: [] },
        lent: noImages,
      });
      await new Promise((resolve) => setTimeout(resolve));
    },
    /**
     * A start puts `item` in the session's index after the first line. Each later line keeps its row
     * and takes the ID of the line after it, as `withMovedPage` leaves them.
     */
    indexGains(agentId: string, item: ConversationItem) {
      const [first, ...later] = lanes[agentId] ?? [];
      if (first === undefined) return;
      const ids = [...later.map(({ itemId }) => itemId), `${agentId}_last`];
      const moved = later.map((line, at) => ({
        ...line,
        itemId: ids[at + 1] as string,
        rowId: rowOf(line),
      }));
      const found = { ...item, itemId: ids[0] as string, rowId: `moved1:${ids[0]}` };
      read.add(found.itemId);
      lanes[agentId] = [first, found, ...moved];
    },
    /** The window lets go of what it holds of a session. */
    leaves: (agentId: string) => void (lanes[agentId] = []),
    /** The reader stands above the end, with the rows of `keys` in view. */
    readsAbove: (keys: readonly string[]) => waiting.stands(new Set(keys)),
    /** Whether the history of a session before its lines here is still to be read. */
    hasEarlier: (agentId: string, earlier: boolean) =>
      void (earlier ? unread.add(agentId) : unread.delete(agentId)),
    /** Every wait the outbox set on its clock is over. */
    lapse: () => waits.splice(0).forEach((run) => run()),
    /** The conversation is opened anew: what the list knew of its rows is gone. */
    reopen: () => {
      // Pages bring what it holds by then.
      for (const { itemId } of Object.values(lanes).flat()) read.add(itemId);
      waiting = new WaitingLines();
      places = new KeptPlaces();
    },
  };
}

describe("the person's own message", () => {
  it("stays under a line of a later time that reached the app before its copy", async () => {
    const room = conversation();
    room.says(LEAD, says("l1", 1_000));
    room.says("ben", says("b1", 2_000));
    room.draw();
    await room.sends("go");
    room.says("ben", says("b2", 10_300));
    expect(room.draw().rows).toEqual(["l1", "b1", "b2", "[go]"]);
    room.says(LEAD, own("u1", "go", 10_100));
    const came = room.draw();
    expect(came.rows).toEqual(["l1", "b1", "b2", "u1"]);
    expect(came.keys.at(-1)).toBe("sending_go");
    expect(room.draw()).toEqual(came);
  });

  it("leaves the list while it is on its way and another agent's session has more to read", async () => {
    const room = conversation();
    room.says("ben", says("b1", 2_000));
    room.draw();
    await room.sends("first");
    await room.sends("second");
    room.draw();
    room.says(LEAD, own("u2", "second", 10_100));
    expect(room.draw().rows).toEqual(["b1", "[first]", "u2"]);
    room.says("ben", says("b2", 10_500));
    room.fallsBehind("ben");
    expect(room.draw().rows).toEqual(["b1", "u2", "b2"]);
  });

  it("stands by its time again once the conversation is opened anew", async () => {
    const room = conversation();
    room.says("ben", says("b1", 2_000));
    room.draw();
    await room.sends("go");
    room.says("ben", says("b2", 10_300));
    room.draw();
    room.says(LEAD, own("u1", "go", 10_100));
    expect(room.draw().rows).toEqual(["b1", "b2", "u1"]);
    room.reopen();
    expect(room.draw().rows).toEqual(["b1", "u1", "b2"]);
  });

  it("stands over what its session says after it, whatever the times", async () => {
    const room = conversation();
    room.says("ben", says("b1", 2_000));
    room.draw();
    await room.sends("go");
    room.says("ben", says("b2", 10_300));
    room.draw();
    room.says(LEAD, own("u1", "go", 10_100));
    room.draw();
    room.says(LEAD, says("l1", 10_200));
    expect(room.draw().rows).toEqual(["b1", "b2", "u1", "l1"]);
    room.says("ben", says("b3", 10_400));
    room.says(LEAD, says("l2", 10_350));
    expect(room.draw().rows).toEqual(["b1", "b2", "u1", "l1", "l2", "b3"]);
  });

  it("stands over an answer stamped in the same millisecond as its copy", async () => {
    const room = conversation();
    room.says("ben", says("b1", 2_000));
    room.draw();
    await room.sends("go");
    room.says(LEAD, own("u1", "go", 10_100));
    room.draw();
    room.says("ada", own("a1", "go", 10_050));
    room.says("ada", says("a2", 10_100));
    expect(room.draw().rows).toEqual(["b1", "a1", "a2"]);
  });

  it("stays as another agent's copy of it comes, stamped earlier", async () => {
    const room = conversation();
    room.says("ben", says("b1", 2_000));
    room.draw();
    await room.sends("go");
    room.says("ben", says("b2", 10_050));
    room.draw();
    room.says(LEAD, own("u1", "go", 10_100));
    expect(room.draw().rows).toEqual(["b1", "b2", "u1"]);
    room.says("ada", own("a1", "go", 10_020));
    const both = room.draw();
    expect(both.rows).toEqual(["b1", "b2", "a1"]);
    expect(both.keys.at(-1)).toBe("sending_go");
  });

  it("keeps its place over a message sent after it whose copy came first", async () => {
    const room = conversation();
    room.says("ben", says("b1", 2_000));
    room.draw();
    await room.sends("one");
    await room.sends("two");
    expect(room.draw().rows).toEqual(["b1", "[one]", "[two]"]);
    room.says(LEAD, own("u2", "two", 10_200));
    const second = room.draw();
    expect(second.rows).toEqual(["b1", "[one]", "u2"]);
    room.says("ben", own("u1", "one", 10_900));
    const first = room.draw();
    expect(first.rows).toEqual(["b1", "u1", "u2"]);
    expect(first.keys).toEqual(second.keys);
  });

  it("keeps its place over one sent after it where no line shows yet", async () => {
    const room = conversation();
    room.draw();
    await room.sends("@Ben first", "ben");
    await room.sends("second");
    expect(room.draw().rows).toEqual(["[@Ben first]", "[second]"]);
    room.says(LEAD, own("u2", "second", 10_100));
    expect(room.draw().rows).toEqual(["[@Ben first]", "u2"]);
    room.says("ben", own("u1", "@Ben first", 10_050));
    expect(room.draw().rows).toEqual(["u1", "u2"]);
  });

  it("keeps its place and its row as its session's index moves (pli_b34352c3)", async () => {
    const room = conversation();
    room.says(LEAD, says("l0", 1_000));
    room.says(LEAD, says("l1", 7_000));
    room.says("ben", says("b1", 8_000));
    room.draw();
    await room.sends("go");
    room.says("ben", says("b2", 10_300));
    room.draw();
    room.says(LEAD, own("u1", "go", 10_100));
    const before = room.draw();
    expect(before.words).toEqual(["l0", "l1", "b1", "b2", "go"]);
    room.indexGains(LEAD, says("found", 1_500));
    const moved = room.draw();
    expect(moved.words).toEqual(["l0", "found", "l1", "b1", "b2", "go"]);
    expect(moved.keys.at(-1)).toBe("sending_go");
  });

  it("keeps its place when its copy came while the list showed history (pli_b34352c3)", async () => {
    const room = conversation();
    room.says(LEAD, says("l1", 1_000));
    room.draw();
    await room.sends("go");
    room.reaches(false);
    room.says("ada", says("a1", 10_150));
    room.says("ben", own("u1", "go", 10_200));
    expect(room.draw().words).toEqual(["l1", "a1", "go"]);
    room.says(LEAD, own("u2", "go", 10_100));
    expect(room.draw().words).toEqual(["l1", "a1", "go"]);
    room.reaches(true);
    expect(room.draw().words).toEqual(["l1", "a1", "go"]);
  });

  it("neither leaves nor shows twice while the reader stands above the end (pli_960b73cd)", async () => {
    const room = conversation();
    room.says(LEAD, says("l1", 1_000));
    room.says("ben", says("b1", 2_000));
    room.draw();
    await room.sends("go");
    room.says("ben", says("b2", 10_300));
    const { keys } = room.draw();
    room.readsAbove(keys.slice(-2).map((key) => (key === "b2" ? "ben:b2" : key)));
    room.says(LEAD, own("u1", "go", 10_100));
    room.draw();
    room.lapse();
    const { rows } = room.draw();
    expect(rows.filter((row) => row === "u1" || row === "[go]")).toHaveLength(1);
    expect(rows).toEqual(["l1", "b1", "b2", "u1"]);
  });

  it("stays until its copy comes, however late, and gives it its row (pli_6f89f452)", async () => {
    const room = conversation();
    room.says(LEAD, says("l1", 1_000));
    room.draw();
    await room.sends("go", "ben");
    room.lapse();
    const waits = room.draw();
    expect(waits.rows).toEqual(["l1", "[go]"]);
    room.says("ben", own("u1", "go", 60_000));
    const came = room.draw();
    expect(came.rows).toEqual(["l1", "u1"]);
    expect(came.keys).toEqual(waits.keys);
  });

  it.each([
    ["the lead", LEAD, []],
    ["an agent it named", "ben", ["ben"]],
  ])(
    "is history once %s is read only from after it, and shows once when that is read",
    async (_, agentId, to) => {
      const room = conversation();
      room.says(LEAD, says("l0", 1_000));
      room.draw();
      await room.sends("go", ...to);
      room.reopen();
      room.hasEarlier(agentId, true);
      if (agentId === LEAD) room.leaves(LEAD);
      room.says(agentId, says("late", 90_000));
      expect(room.draw().words).not.toContain("go");
      room.hasEarlier(agentId, false);
      room.reads(agentId, own("u1", "go", 10_100));
      expect(room.draw().rows.filter((row) => row === "u1" || row === "[go]")).toEqual(["u1"]);
      expect(room.draw().rows.at(-1)).toBe("late");
    },
  );

  it("stands until its copy comes though it reached its agent long after the press", async () => {
    const room = conversation();
    room.says(LEAD, says("l0", 1_000));
    room.draw();
    const reaches = room.slows();
    await room.sends("go", "ben");
    room.reopen();
    room.hasEarlier(LEAD, true);
    room.leaves(LEAD);
    room.says(LEAD, says("l9", 90_000));
    expect(room.draw().rows).toEqual(["l9", "[go]"]);
    await reaches(100_000);
    expect(room.draw().rows).toEqual(["l9", "[go]"]);
    room.says("ben", own("u1", "go", 99_900));
    expect(room.draw().rows).toEqual(["l9", "u1"]);
  });

  it("shows again once the history that hid it is read, before its own session is (pli_a1fd1516)", async () => {
    const room = conversation();
    room.says(LEAD, says("l1", 1_000));
    room.draw();
    await room.sends("@Ben go", "ben");
    expect(room.draw().rows).toEqual(["l1", "[@Ben go]"]);
    // The person comes back once the lead's newest page starts after the message; Ben's is not read.
    room.leaves(LEAD);
    room.says(LEAD, says("l9", 30_000));
    room.hasEarlier(LEAD, true);
    room.reopen();
    expect(room.draw().rows).toEqual(["l9"]);
    room.reads(LEAD, says("l1", 1_000));
    room.hasEarlier(LEAD, false);
    expect(room.draw().rows).toEqual(["l1", "l9", "[@Ben go]"]);
    room.reads("ben", own("u1", "@Ben go", 10_100));
    const came = room.draw();
    expect(came.rows).toEqual(["l1", "l9", "u1"]);
    expect(room.draw()).toEqual(came);
  });

  it("takes its time's place when the page that brings it also ends its being history (pli_a1fd1516)", async () => {
    const room = conversation();
    room.says(LEAD, says("l1", 1_000));
    room.draw();
    await room.sends("go");
    room.leaves(LEAD);
    room.says(LEAD, says("l9", 30_000));
    room.hasEarlier(LEAD, true);
    room.reopen();
    expect(room.draw().rows).toEqual(["l9"]);
    room.reads(LEAD, own("u1", "go", 10_100));
    room.reads(LEAD, says("l1", 1_000));
    room.hasEarlier(LEAD, false);
    expect(room.draw().rows).toEqual(["l1", "u1", "l9"]);
    expect(room.draw().rows).toEqual(["l1", "u1", "l9"]);
  });

  it("is history while a session it did not go to is read only from after it, and its copy too", async () => {
    const room = conversation();
    room.says(LEAD, says("l1", 1_000));
    await room.sends("go");
    expect(room.draw().rows).toEqual(["l1", "[go]"]);
    room.hasEarlier("ben", true);
    room.says("ben", says("b1", 90_000));
    expect(room.draw().rows).toEqual(["b1"]);
    room.says(LEAD, own("u1", "go", 10_100));
    expect(room.draw().rows).toEqual(["b1"]);
  });
});

describe("a line that comes late", () => {
  /** A room at rest that shows a line of each of two agents. */
  const opened = () => {
    const room = conversation();
    room.says(LEAD, says("l1", 1_000));
    room.says("ben", says("b1", 2_000));
    room.draw();
    return room;
  };

  it("stands under the last line, and by its time once the conversation is opened anew", () => {
    const room = opened();
    room.says(LEAD, says("l2", 1_500));
    expect(room.draw().rows).toEqual(["l1", "b1", "l2"]);
    room.says("ben", says("b2", 3_000));
    expect(room.draw().rows).toEqual(["l1", "b1", "l2", "b2"]);
    room.reopen();
    expect(room.draw().rows).toEqual(["l1", "l2", "b1", "b2"]);
  });

  it("waits for nothing while the reader stands above the end", () => {
    const room = opened();
    room.readsAbove(["l1", "ben:b1"]);
    room.says(LEAD, says("l2", 1_500));
    expect(room.draw().rows).toEqual(["l1", "b1", "l2"]);
  });

  it("stands in time order with those that come with it, over what its session says next", () => {
    const room = opened();
    room.says(LEAD, says("l2", 1_700));
    room.says("ada", says("a1", 1_600));
    expect(room.draw().rows).toEqual(["l1", "b1", "a1", "l2"]);
    room.says("ada", says("a2", 1_650));
    expect(room.draw().rows).toEqual(["l1", "b1", "a1", "l2", "a2"]);
  });

  it("stands under a message the person sent after it began", async () => {
    const room = opened();
    await room.sends("go");
    room.says(LEAD, own("u1", "go", 10_100));
    room.draw();
    room.says("ben", says("b2", 9_000));
    expect(room.draw().rows).toEqual(["l1", "b1", "u1", "b2"]);
  });

  it("stands over a message whose copy comes in the same commit, however often it is drawn", async () => {
    const room = opened();
    await room.sends("go");
    room.draw();
    room.says("ada", says("a1", 1_600));
    room.says(LEAD, own("u1", "go", 1_550 + SENT_AT));
    expect(room.draw().rows).toEqual(["l1", "b1", "a1", "u1"]);
    expect(room.draw().rows).toEqual(["l1", "b1", "a1", "u1"]);
  });

  it("moves no line its own session said after it that shows already", () => {
    const room = opened();
    room.says(LEAD, says("l3", 3_000));
    room.draw();
    room.says(LEAD, says("l2", 2_500));
    expect(room.draw().rows).toEqual(["l1", "b1", "l3", "l2"]);
    expect(room.draw().rows).toEqual(["l1", "b1", "l3", "l2"]);
  });

  it("goes in by its time when a page brought it, but after what its session said before", () => {
    const room = opened();
    room.reads(LEAD, says("l2", 1_500));
    expect(room.draw().rows).toEqual(["l1", "l2", "b1"]);
    room.says("ada", says("a1", 1_600));
    expect(room.draw().rows).toEqual(["l1", "l2", "b1", "a1"]);
    room.reads("ada", says("a2", 1_700));
    expect(room.draw().rows).toEqual(["l1", "l2", "b1", "a1", "a2"]);
  });

  it("goes in by its time where the list shows history", () => {
    const room = opened();
    room.reaches(false);
    room.says(LEAD, says("l2", 1_500));
    expect(room.draw().rows).toEqual(["l1", "l2", "b1"]);
  });
});
