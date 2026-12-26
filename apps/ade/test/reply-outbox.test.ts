// The replies on their way (ADE design patterns, "Sending"): out of the card once, never lost.
import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { readHeld, writeHeld } from "../src/features/conversation/model/held-replies";
import { arrivedCopies, outgoingRows } from "../src/features/conversation/model/outgoing-rows";
import { outboxFor } from "../src/features/conversation/model/outboxes";
import {
  type Carrier,
  lostImages,
  ReplyOutbox,
} from "../src/features/conversation/model/reply-outbox";

const CARD = "reply:wsp_1";

/** The app's drafts, with what a restart would find: only what was stored by `save`. */
function drafts(stored = new Map<string, string>()) {
  const live = new Map(stored);
  return {
    stored,
    read: (key: string) => live.get(key) ?? "",
    write: (key: string, text: string) =>
      void (text === "" ? live.delete(key) : live.set(key, text)),
    save: () => {
      stored.clear();
      for (const [key, text] of live) stored.set(key, text);
    },
  };
}

/** A clock whose waits run when told. */
function clock() {
  const waits: (() => void)[] = [];
  return {
    now: () => 10_000,
    after: (run: () => void) => void waits.push(run),
    lapse: () => waits.splice(0).forEach((run) => run()),
  };
}

/** An agent that answers each send when told. */
function agent() {
  const sent: { text: string; answer: () => void; refuse: (failure: Error) => void }[] = [];
  const send: Carrier["send"] = (text) =>
    new Promise((resolve, reject) => sent.push({ text, answer: resolve, refuse: reject }));
  return { sent, send, texts: () => sent.map((reply) => reply.text) };
}

const reply = (words: string) => ({
  key: `sending_${words}`,
  text: words,
  marks: [],
  card: { words, images: [], files: [] },
});

const settled = () => new Promise((resolve) => setTimeout(resolve));

const said = (itemId: string, text: string, createdAtMs = 10_000): ConversationItem => ({
  kind: "user_message",
  itemId,
  createdAtMs,
  state: "complete",
  text,
});

describe("a reply on its way", () => {
  it("is stored before it goes out", () => {
    const saved = drafts();
    const storedAtSend: string[] = [];
    const outbox = new ReplyOutbox(saved, CARD, clock());
    outbox.connect({
      send: () => {
        storedAtSend.push(...readHeld(drafts(saved.stored), CARD).map((held) => held.text));
        return new Promise(() => undefined);
      },
      check: undefined,
    });
    outbox.post(reply("go on"));
    expect(storedAtSend).toEqual(["go on"]);
  });

  it("goes out once and in order while another is on its way", async () => {
    const { sent, send, texts } = agent();
    const outbox = new ReplyOutbox(drafts(), CARD, clock());
    outbox.connect({ send, check: undefined });
    outbox.post(reply("one"));
    outbox.post(reply("two"));
    outbox.connect({ send, check: undefined });
    expect(texts()).toEqual(["one"]);
    sent[0]?.answer();
    await settled();
    expect(texts()).toEqual(["one", "two"]);
  });

  it("is forgotten by the store once the agent has it", async () => {
    const saved = drafts();
    const { sent, send } = agent();
    const outbox = new ReplyOutbox(saved, CARD, clock());
    outbox.connect({ send, check: undefined });
    outbox.post(reply("go on"));
    sent[0]?.answer();
    await settled();
    expect(readHeld(saved, CARD)).toEqual([]);
  });

  it("comes back with those behind it, in order, and stays stored until the card has them", async () => {
    const saved = drafts();
    const { sent, send, texts } = agent();
    const outbox = new ReplyOutbox(saved, CARD, clock());
    outbox.connect({ send, check: undefined });
    outbox.post(reply("one"));
    outbox.post(reply("two"));
    const failure = new Error("session_ended");
    sent[0]?.refuse(failure);
    await settled();
    expect(texts()).toEqual(["one"]);
    expect(outbox.store.getState().replies).toEqual([]);
    expect(readHeld(saved, CARD).map((held) => held.text)).toEqual(["one", "two"]);
    const back = outbox.takeReturned();
    expect(back?.replies.map((returned) => returned.card.words)).toEqual(["one", "two"]);
    expect(back?.cause).toEqual({ kind: "failed", failure });
    expect(readHeld(saved, CARD)).toEqual([]);
    expect(outbox.takeReturned()).toBeNull();
  });

  it("has reached the agent once its copy arrived, whatever the answer says", async () => {
    const { sent, send } = agent();
    const outbox = new ReplyOutbox(drafts(), CARD, clock());
    outbox.connect({ send, check: undefined });
    outbox.post(reply("go on"));
    outbox.land(new Map([["itm_1", "sending_go on"]]));
    sent[0]?.refuse(new Error("application_timeout"));
    await settled();
    const { replies, returned, rows } = outbox.store.getState();
    expect(replies).toEqual([]);
    expect(returned).toBeNull();
    expect(rows.get("itm_1")).toBe("sending_go on");
  });

  it("leaves the conversation in the end when its copy never comes", async () => {
    const time = clock();
    const { sent, send } = agent();
    const outbox = new ReplyOutbox(drafts(), CARD, time);
    outbox.connect({ send, check: undefined });
    outbox.post(reply("go on"));
    sent[0]?.answer();
    await settled();
    expect(outbox.store.getState().replies).toHaveLength(1);
    time.lapse();
    expect(outbox.store.getState().replies).toEqual([]);
  });

  it("stores the number a retry takes in place of its first", () => {
    const saved = drafts();
    const next = `msg_${"b".repeat(24)}`;
    const outbox = new ReplyOutbox(saved, CARD, clock());
    outbox.connect({
      send: (_text, _images, numbering) => {
        numbering?.renumbered(next);
        return new Promise(() => undefined);
      },
      check: () => Promise.resolve("written"),
    });
    outbox.post(reply("go on"));
    expect(readHeld(drafts(saved.stored), CARD)[0]?.messageId).toBe(next);
  });

  it("belongs to its conversation, also after the person left it", () => {
    const saved = drafts();
    expect(outboxFor(saved, CARD)).toBe(outboxFor(saved, CARD));
    expect(outboxFor(saved, CARD)).not.toBe(outboxFor(saved, "reply:wsp_2"));
    expect(outboxFor(saved, undefined)).not.toBe(outboxFor(saved, undefined));
  });
});

describe("a reply on its way when the app ended", () => {
  const number = `msg_${"a".repeat(24)}`;
  const ended = (messageId: string | undefined) => {
    const saved = drafts();
    writeHeld(saved, CARD, [
      { messageId, sentAtMs: 10_000, text: "go on", to: [], has: [], images: 0 },
    ]);
    return saved;
  };

  it.each([
    ["written", null],
    ["returned", { kind: "not_sent" }],
    ["absent", { kind: "not_sent" }],
    ["unknown", { kind: "unsure" }],
  ] as const)("is asked after and never sent: %s", async (outcome, cause) => {
    const asked: string[] = [];
    const { send, texts } = agent();
    const saved = ended(number);
    const outbox = new ReplyOutbox(saved, CARD, clock());
    expect(outbox.store.getState().replies.map((held) => held.text)).toEqual(["go on"]);
    const check = (messageId: string) => {
      asked.push(messageId);
      return Promise.resolve(outcome);
    };
    outbox.connect({ send, check });
    await settled();
    expect(asked).toEqual([number]);
    expect(texts()).toEqual([]);
    expect(outbox.store.getState().returned?.cause ?? null).toEqual(cause);
    outbox.takeReturned();
    expect(readHeld(saved, CARD)).toEqual([]);
  });

  it("waits for a session host that can be asked, and then says nothing is known", async () => {
    const time = clock();
    const outbox = new ReplyOutbox(ended(number), CARD, time);
    outbox.connect({ send: agent().send, check: undefined });
    await settled();
    expect(outbox.store.getState().returned).toBeNull();
    time.lapse();
    await settled();
    expect(outbox.store.getState().returned?.cause).toEqual({ kind: "unsure" });
  });

  it("is asked after once the session host is known to answer", async () => {
    const outbox = new ReplyOutbox(ended(number), CARD, clock());
    outbox.connect({ send: agent().send, check: undefined });
    outbox.connect({ send: agent().send, check: () => Promise.resolve("absent") });
    await settled();
    expect(outbox.store.getState().returned?.cause).toEqual({ kind: "not_sent" });
  });

  it("says nothing is known when asking fails, or it had no number", async () => {
    for (const saved of [ended(number), ended(undefined)]) {
      const outbox = new ReplyOutbox(saved, CARD, clock());
      outbox.connect({ send: agent().send, check: () => Promise.reject(new Error("gone")) });
      await settled();
      expect(outbox.store.getState().returned?.cause).toEqual({ kind: "unsure" });
    }
  });

  it("comes back with how many of its images are gone", async () => {
    const saved = drafts();
    const image = { mediaType: "image/png" as const, data: "", width: 1, height: 1 };
    const before = new ReplyOutbox(saved, CARD, clock());
    before.connect({ send: agent().send, check: () => Promise.resolve("absent") });
    before.post({ ...reply("look"), card: { words: "look", images: [image, image], files: [] } });
    expect(before.store.getState().replies.map(lostImages)).toEqual([0]);

    const outbox = new ReplyOutbox(drafts(saved.stored), CARD, clock());
    outbox.connect({ send: agent().send, check: () => Promise.resolve("absent") });
    await settled();
    expect(outbox.store.getState().returned?.replies.map(lostImages)).toEqual([2]);
  });

  it("keeps its words whole, line breaks and all, and drops those stored before", () => {
    const saved = drafts();
    const three = { messageId: undefined, sentAtMs: 2, text: "three", to: [], has: [], images: 0 };
    const one = {
      ...three,
      messageId: number,
      text: "one\n\ntwo",
      to: ["agt_a", "agt_b"],
      images: 2,
    };
    writeHeld(saved, CARD, [{ ...one, has: ["agt_a"] }, three]);
    expect(readHeld(saved, CARD)).toEqual([{ ...one, has: ["agt_a"] }, three]);
    writeHeld(saved, CARD, [three]);
    expect(readHeld(saved, CARD)).toEqual([three]);
  });
});

describe("a reply on its way in the conversation", () => {
  /** What the outbox holds after `keys` were sent with the same words: the first goes, the rest wait. */
  const going = (text: string, ...keys: string[]) => {
    const outbox = new ReplyOutbox(drafts(), CARD, clock());
    outbox.connect({ send: () => new Promise(() => undefined), check: undefined });
    for (const key of keys) outbox.post({ ...reply(text), key });
    return outbox.store.getState().replies;
  };

  it("stands at the end until the session's copy takes its row", () => {
    const replies = going("go on", "sending_1");
    expect(outgoingRows(replies, new Map()).map((row) => [row.itemId, row.text])).toEqual([
      ["sending_1", "go on"],
    ]);
    const copies = arrivedCopies([said("itm_1", "go on")], replies, new Map());
    expect([...copies]).toEqual([["itm_1", "sending_1"]]);
    expect(outgoingRows(replies, copies)).toEqual([]);
  });

  it("takes no message said before it, none with other words, and none another row holds", () => {
    const replies = going("yes", "sending_1");
    const items = [said("itm_old", "yes", 8_000), said("itm_other", "no"), said("itm_held", "yes")];
    expect(arrivedCopies(items, replies, new Map([["itm_held", "sending_x"]])).size).toBe(0);
  });

  it("gives no copy to a reply that still waits behind another", () => {
    const items = [said("itm_1", "yes"), said("itm_2", "yes")];
    const copies = arrivedCopies(items, going("yes", "sending_1", "sending_2"), new Map());
    expect([...copies]).toEqual([["itm_1", "sending_1"]]);
  });

  it("gives each of two sent replies with the same words its own copy", () => {
    const replies = going("yes", "sending_1", "sending_2").map((reply) => ({
      ...reply,
      stage: "sent" as const,
    }));
    const both = arrivedCopies([said("itm_1", "yes"), said("itm_2", "yes")], replies, new Map());
    expect([...both]).toEqual([
      ["itm_1", "sending_1"],
      ["itm_2", "sending_2"],
    ]);
    expect(arrivedCopies([said("itm_1", "yes")], replies, new Map()).size).toBe(1);
  });

  it("takes no message with another number of images", () => {
    const [reply] = going("look", "sending_1");
    const mark = { imageId: "a".repeat(64), mediaType: "image/png" as const };
    const pictured = [{ ...reply!, marks: [mark] }];
    expect(arrivedCopies([said("itm_1", "look")], pictured, new Map()).size).toBe(0);
    const copy = { ...said("itm_2", "look"), images: [mark] };
    expect([...arrivedCopies([copy], pictured, new Map())]).toEqual([["itm_2", "sending_1"]]);
  });

  it("knows a held reply by its words, whether its copy has the images or not", () => {
    const [reply] = going("look", "sending_1");
    const mark = { imageId: "a".repeat(64), mediaType: "image/png" as const };
    const held = [{ ...reply!, held: true, images: 1 }];
    const bare = said("itm_1", "look");
    const pictured = { ...said("itm_2", "look"), images: [mark] };
    for (const copy of [bare, pictured])
      expect([...arrivedCopies([copy], held, new Map())]).toEqual([[copy.itemId, "sending_1"]]);
  });
});
