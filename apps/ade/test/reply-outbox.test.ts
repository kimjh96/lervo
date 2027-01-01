// The replies on their way (ADE design patterns, "Sending"): out of the card once, never lost.
import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { withAttachedFiles } from "../src/features/conversation/model/message-files";
import { HeldReplies } from "../src/features/conversation/model/held-replies";
import { arrivedCopies, outgoingRows } from "../src/features/conversation/model/outgoing-rows";
import { outboxFor } from "../src/features/conversation/model/outboxes";
import { lostImages } from "../src/features/conversation/model/outgoing-reply";
import { ReplyOutbox } from "../src/features/conversation/model/reply-outbox";
import type { Carrier } from "../src/features/conversation/model/reply-sending";
import type { PreparedImage } from "../src/ports";
import { lentImages, noImages, type Stored, storedDrafts } from "./stored-drafts";

const CARD = "reply:wsp_1";

const picture = (data: string): PreparedImage => ({
  mediaType: "image/png",
  data,
  width: 1,
  height: 1,
});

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
  lent: noImages,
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
    const saved = storedDrafts();
    const storedAtSend: string[] = [];
    const outbox = new ReplyOutbox(saved, CARD, clock());
    outbox.connect({
      send: () => {
        storedAtSend.push(
          ...new HeldReplies(storedDrafts(saved.stored), CARD).read().map((held) => held.text),
        );
        return new Promise(() => undefined);
      },
      check: undefined,
    });
    outbox.post(reply("go on"));
    expect(storedAtSend).toEqual(["go on"]);
  });

  it("goes out once and in order while another is on its way", async () => {
    const { sent, send, texts } = agent();
    const outbox = new ReplyOutbox(storedDrafts(), CARD, clock());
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
    const saved = storedDrafts();
    const { sent, send } = agent();
    const outbox = new ReplyOutbox(saved, CARD, clock());
    outbox.connect({ send, check: undefined });
    outbox.post(reply("go on"));
    sent[0]?.answer();
    await settled();
    expect(new HeldReplies(saved, CARD).read()).toEqual([]);
  });

  it("comes back with those behind it, in order, and stays stored until the card has them", async () => {
    const saved = storedDrafts();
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
    expect(new HeldReplies(saved, CARD).read().map((held) => held.text)).toEqual(["one", "two"]);
    const back = outbox.takeReturned();
    expect(back?.replies.map((returned) => returned.card.words)).toEqual(["one", "two"]);
    expect(back?.cause).toEqual({ kind: "failed", failure });
    expect(new HeldReplies(saved, CARD).read()).toEqual([]);
    expect(outbox.takeReturned()).toBeNull();
  });

  it("has reached the agent once its copy arrived, whatever the answer says", async () => {
    const { sent, send } = agent();
    const outbox = new ReplyOutbox(storedDrafts(), CARD, clock());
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

  it("stands until its copy comes, however late that is", async () => {
    const time = clock();
    const { sent, send } = agent();
    const outbox = new ReplyOutbox(storedDrafts(), CARD, time);
    outbox.connect({ send, check: undefined });
    outbox.post(reply("go on"));
    sent[0]?.answer();
    await settled();
    time.lapse();
    expect(outgoingRows(outbox.store.getState().replies, new Map())).toHaveLength(1);
    outbox.land(new Map([["itm_1", "sending_go on"]]));
    expect(outbox.store.getState().replies).toEqual([]);
  });

  it("stores the number a retry takes in place of its first", () => {
    const saved = storedDrafts();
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
    expect(new HeldReplies(storedDrafts(saved.stored), CARD).read()[0]?.messageId).toBe(next);
  });

  it("belongs to its conversation, also after the person left it", () => {
    const saved = storedDrafts();
    expect(outboxFor(saved, CARD)).toBe(outboxFor(saved, CARD));
    expect(outboxFor(saved, CARD)).not.toBe(outboxFor(saved, "reply:wsp_2"));
    expect(outboxFor(saved, undefined)).not.toBe(outboxFor(saved, undefined));
  });
});

describe("a reply on its way when the app ended", () => {
  const number = `msg_${"a".repeat(24)}`;
  const ended = (messageId: string | undefined) => {
    const saved = storedDrafts();
    new HeldReplies(saved, CARD).write([
      { messageId, sentAtMs: 10_000, text: "go on", to: [], has: [], images: 0, kept: [] },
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
    expect(new HeldReplies(saved, CARD).read()).toEqual([]);
  });

  it("counts as with its agent since the press, once the agent turns out to have it", async () => {
    const outbox = new ReplyOutbox(ended(number), CARD, { ...clock(), now: () => 90_000 });
    outbox.connect({ send: agent().send, check: () => Promise.resolve("written") });
    await settled();
    const { replies } = outbox.store.getState();
    expect(replies.map(({ stage, reachedAtMs }) => [stage, reachedAtMs])).toEqual([
      ["sent", 10_000],
    ]);
  });

  it("comes back with its files as files, not as the lines the agent reads", async () => {
    const saved = storedDrafts();
    const path = "/Users/me/Downloads/quote.pdf";
    const text = withAttachedFiles("go on", [path]);
    new HeldReplies(saved, CARD).write([
      { messageId: number, sentAtMs: 10_000, text, to: [], has: [], images: 0, kept: [] },
    ]);
    const outbox = new ReplyOutbox(saved, CARD, clock());
    outbox.connect({ send: agent().send, check: () => Promise.resolve("absent") });
    await settled();
    const card = outbox.store.getState().returned?.replies[0]?.card;
    expect(card?.words).toBe("go on");
    expect(card?.files.map((file) => file.path)).toEqual([path]);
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

  /** The app as it ended with a reply of each of these images on its way. */
  const endedWith = (...replies: PreparedImage[][]) => {
    const saved = storedDrafts();
    const before = new ReplyOutbox(saved, CARD, clock());
    before.connect({ send: agent().send, check: () => Promise.resolve("absent") });
    replies.forEach((images, index) =>
      before.post({
        ...reply(`look ${index}`),
        card: { words: `look ${index}`, images, files: [] },
        lent: lentImages(saved, images),
      }),
    );
    expect(before.store.getState().replies.map(lostImages)).toEqual(replies.map(() => 0));
    return saved.stored;
  };
  const startAgain = async (stored: Stored) => {
    const outbox = new ReplyOutbox(storedDrafts(stored), CARD, clock());
    outbox.connect({ send: agent().send, check: () => Promise.resolve("absent") });
    await settled();
    await settled();
    return outbox;
  };

  it("comes back with its own images, also beside one sent in the same millisecond", async () => {
    const outbox = await startAgain(endedWith([picture("a"), picture("b")], [picture("c")]));
    const back = outbox.takeReturned()?.replies ?? [];
    expect(back.map(lostImages)).toEqual([0, 0]);
    expect(back.map(({ card }) => card.images.map(({ data }) => data))).toEqual([
      ["a", "b"],
      ["c"],
    ]);
  });

  it("comes back only once its images are read, however fast the session host answers", async () => {
    const drafts = storedDrafts(endedWith([picture("a")]));
    let read = () => {};
    const reading = new Promise<void>((resolve) => (read = resolve));
    const readImages = (key: string) => reading.then(() => drafts.readImages(key));
    const outbox = new ReplyOutbox({ ...drafts, readImages }, CARD, clock());
    outbox.connect({ send: agent().send, check: () => Promise.resolve("absent") });
    await settled();
    expect(outbox.store.getState().returned).toBeNull();
    read();
    await settled();
    await settled();
    expect(outbox.store.getState().returned?.replies.map(lostImages)).toEqual([0]);
  });

  it("hands the card its stored images with it, and counts only those that are there", async () => {
    const stored = endedWith([picture("a"), picture("b")], [picture("c")], []);
    const [first, second, third] = [...stored.images.keys()];
    stored.images.delete(second!);
    const outbox = await startAgain(stored);
    expect(outbox.takeReturned()?.lent).toEqual([
      { kept: [`0 ${first}`], stored: expect.any(Promise), unread: false },
      { kept: [`0 ${third}`], stored: expect.any(Promise), unread: false },
    ]);
    expect([...stored.images.keys()]).toEqual([first, third]);
  });

  it("says that its images could not be kept, while it is on its way", async () => {
    for (const kept of [true, false]) {
      const drafts = { ...storedDrafts(), writeImages: async () => kept };
      const outbox = new ReplyOutbox(drafts, CARD, clock());
      outbox.connect({ send: agent().send, check: undefined });
      outbox.post({
        ...reply("look"),
        card: { words: "look", images: [picture("a")], files: [] },
        lent: lentImages(drafts, [picture("a")]),
      });
      await settled();
      expect(outbox.store.getState().replies.map(({ unkept }) => unkept)).toEqual([!kept]);
    }
  });

  it("comes back with how many of its images are gone", async () => {
    const stored = endedWith([picture("a"), picture("b")]);
    stored.images.clear();
    const outbox = await startAgain(stored);
    const replies = outbox.store.getState().returned?.replies ?? [];
    expect(replies.map(lostImages)).toEqual([2]);
    expect(replies.map(({ unread }) => unread)).toEqual([false]);
  });

  it("says so when its images could not be read", async () => {
    const drafts = storedDrafts(endedWith([picture("a")]));
    const outbox = new ReplyOutbox({ ...drafts, readImages: async () => null }, CARD, clock());
    outbox.connect({ send: agent().send, check: () => Promise.resolve("absent") });
    await settled();
    await settled();
    const replies = outbox.store.getState().returned?.replies ?? [];
    expect(replies.map(lostImages)).toEqual([1]);
    expect(replies.map(({ unread }) => unread)).toEqual([true]);
    const [place] = drafts.stored.images.keys();
    expect(outbox.takeReturned()?.lent).toEqual([
      { kept: [`0 ${place}`], stored: expect.any(Promise), unread: true },
    ]);
    expect(drafts.stored.images.size).toBe(1);
  });

  it("forgets its images once the agent has it, but not when it comes back", async () => {
    const saved = storedDrafts();
    const lead = agent();
    const outbox = new ReplyOutbox(saved, CARD, clock());
    outbox.connect({ send: lead.send, check: undefined });
    const card = { words: "look", images: [picture("a")], files: [] };
    outbox.post({ ...reply("look"), card, lent: lentImages(saved, card.images) });
    expect(saved.stored.images.size).toBe(1);
    lead.sent[0]?.answer();
    await settled();
    expect(saved.stored.images.size).toBe(0);
    outbox.post({ ...reply("again"), card, lent: lentImages(saved, card.images) });
    lead.sent[1]?.refuse(new Error("gone"));
    await settled();
    outbox.takeReturned();
    expect(saved.stored.images.size).toBe(1);
  });

  it("comes back with its images as the version before stored them, all in one place", async () => {
    const place = `${CARD}\u0000sending\u000010000`;
    const outbox = await startAgain({
      words: new Map([[`${CARD}\u0000sending`, `${number} 10000 to= has= images=2\nlook`]]),
      images: new Map([[place, [picture("a"), picture("b")]]]),
    });
    const back = outbox.takeReturned();
    expect(back?.replies.map(({ card }) => [card.words, card.images])).toEqual([
      ["look", [picture("a"), picture("b")]],
    ]);
    expect(back?.lent.map(({ kept }) => kept)).toEqual([[`0 ${place}`, `1 ${place}`]]);
  });

  // 0.27.28 finds no reply behind a line it cannot read, and stores its next one over the words.
  it("is stored as 0.27.28 reads it, with where its images are beside it", () => {
    const saved = storedDrafts();
    const held = { messageId: number, sentAtMs: 10_000, text: "look", to: [], has: [] };
    const kept = ["0 reply:1\u0000images\u0000a"];
    new HeldReplies(saved, CARD).write([
      { ...held, images: 1, kept },
      { ...held, sentAtMs: 10_001, images: 0, kept: [] },
    ]);
    expect(saved.read(`${CARD}\u0000sending`)).toBe(`${number} 10000 to= has= images=1\nlook`);
    expect(saved.read(`${CARD}\u0000sending\u00001`)).toBe(
      `${number} 10001 to= has= images=0\nlook`,
    );
    expect(new HeldReplies(saved, CARD).read().map((reply) => reply.kept)).toEqual([kept, []]);
  });

  it("does not take the images of another that 0.27.28 stored its own over", () => {
    const saved = storedDrafts();
    const held = { messageId: number, sentAtMs: 10_000, text: "look", to: [], has: [] };
    new HeldReplies(saved, CARD).write([
      { ...held, images: 1, kept: ["0 reply:1\u0000images\u0000a"] },
    ]);
    saved.write(`${CARD}\u0000sending`, `${number} 10002 to= has= images=1\nmine`);
    expect(new HeldReplies(saved, CARD).read().map((reply) => reply.kept)).toEqual([
      [`0 ${CARD}\u0000sending\u000010002`],
    ]);
  });

  it("is no longer stored when its images are forgotten", async () => {
    const saved = storedDrafts();
    const [place, ...kept] = ["card\u0000images\u0000a", "0 card\u0000images\u0000a"];
    await saved.writeImages(place!, [picture("a")]);
    const named: boolean[] = [];
    const held = new HeldReplies(
      {
        ...saved,
        writeImages: (key, images) => {
          named.push([...saved.stored.words.values()].some((text) => text.includes(key)));
          return saved.writeImages(key, images);
        },
      },
      CARD,
    );
    const look = { messageId: number, sentAtMs: 10_000, text: "look", to: [], has: [] };
    held.write([{ ...look, images: 1, kept }]);
    held.save();
    expect([...saved.stored.words.values()].some((text) => text.includes(place!))).toBe(true);
    held.write([]);
    expect(named).toEqual([false]);
  });

  it("keeps its words whole, line breaks and all, and drops those stored before", () => {
    const saved = storedDrafts();
    const none = { to: [], has: [], images: 0, kept: [] };
    const three = { messageId: undefined, sentAtMs: 2, text: "three", ...none };
    const one = {
      ...three,
      messageId: number,
      text: "one\n\ntwo",
      to: ["agt_a", "agt_b"],
      images: 2,
      kept: ["0 reply:1\u0000images\u0000a", "0 reply:1\u0000images\u0000b"],
    };
    new HeldReplies(saved, CARD).write([{ ...one, has: ["agt_a"] }, three]);
    expect(new HeldReplies(saved, CARD).read()).toEqual([{ ...one, has: ["agt_a"] }, three]);
    new HeldReplies(saved, CARD).write([three]);
    expect(new HeldReplies(saved, CARD).read()).toEqual([three]);
  });
});

describe("a reply on its way in the conversation", () => {
  /** What the outbox holds after `keys` were sent with the same words: the first goes, the rest wait. */
  const going = (text: string, ...keys: string[]) => {
    const outbox = new ReplyOutbox(storedDrafts(), CARD, clock());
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
