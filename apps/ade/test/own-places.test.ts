// Where the person's own message stands in an open conversation (Lervo ADE rooms, "The person's own
// message"): its row stays as the session's copy takes it, whichever line reached the app first.
import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { DrawnLines } from "../src/features/conversation/model/drawn-lines";
import { outgoingRows, standingRows } from "../src/features/conversation/model/outgoing-rows";
import { OwnPlaces } from "../src/features/conversation/model/own-places";
import { ReplyOutbox } from "../src/features/conversation/model/reply-outbox";
import type { Carrier } from "../src/features/conversation/model/reply-sending";
import { recordedSender, roomView } from "../src/features/conversation/model/room";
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
  const outbox = new ReplyOutbox(storedDrafts(), undefined, {
    now: () => SENT_AT,
    after: (run) => void waits.push(run),
  });
  const send: Carrier["send"] = () => Promise.resolve();
  outbox.connect({ send, check: undefined });
  const lanes: Record<string, ConversationItem[]> = { [LEAD]: [] };
  const [named, drawn] = [new WeakMap(), new DrawnLines()];
  let waiting = new WaitingLines();
  let places = new OwnPlaces();
  const windowOf = (items: ConversationItem[]) => ({ items, hasEarlier: false, hasLater: false });
  const draw = () => {
    const { replies, rows } = outbox.store.getState();
    places.takes({ replies, rows, shows: true });
    const members = Object.entries(lanes)
      .filter(([agentId]) => agentId !== LEAD)
      .map(([agentId, items]) => ({
        agentId,
        sessionId: agentId,
        window: windowOf([...items]),
      }));
    const lead = windowOf([...(lanes[LEAD] ?? [])]);
    const view = roomView(lead, LEAD, members, recordedSender, named, drawn, waiting, places);
    const keyed = new Map([...standingRows(rows, view.copies), ...view.landed]);
    const pending = outgoingRows(replies, view.landed).filter(
      ({ itemId }) => !view.standing.has(itemId),
    );
    const items = [...view.window.items, ...pending];
    outbox.land(view.landed);
    return {
      rows: items.map((item) =>
        item.itemId.startsWith("sending_") && item.kind === "user_message"
          ? `[${item.text}]`
          : item.itemId.replace(/^.*:/u, ""),
      ),
      keys: items.map(({ itemId }) => keyed.get(itemId) ?? itemId),
    };
  };
  return {
    draw,
    says: (agentId: string, item: ConversationItem) => {
      lanes[agentId] = [...(lanes[agentId] ?? []), item];
    },
    /** Sends a message; its answer comes at once, and its copy when the test says. */
    async sends(words: string) {
      outbox.post({
        key: `sending_${words}`,
        text: words,
        marks: [],
        card: { words, images: [], files: [] },
        lent: noImages,
      });
      await new Promise((resolve) => setTimeout(resolve));
    },
    /** The reader stands above the end, with the rows of `keys` in view. */
    readsAbove: (keys: readonly string[]) => waiting.stands(new Set(keys)),
    /** The time a sent row waits for its copy is over. */
    lapse: () => waits.splice(0).forEach((run) => run()),
    /** The conversation is opened anew: what the list knew of its rows is gone. */
    reopen: () => {
      waiting = new WaitingLines();
      places = new OwnPlaces();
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
});
