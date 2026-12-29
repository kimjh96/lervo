// What a reply card held when the app was killed (Lervo ADE sessions, "Between two places"). The
// webview answers that a draft is stored before the disk has it, so the next app can find the card
// as it was before the press that sent it, while the agent has the words.
import { describe, expect, it, vi } from "vitest";

import { withAttachedFiles } from "../src/features/conversation/model/message-files";
import { HeldReplies } from "../src/features/conversation/model/held-replies";
import { Attachments } from "../src/features/conversation/model/attachments";
import { storedNumber } from "../src/features/conversation/model/card-number";
import { ReplyOutbox } from "../src/features/conversation/model/reply-outbox";
import type { Carrier, ReplyOutcome } from "../src/features/conversation/model/reply-sending";
import type { AttachedFile, Drafts, PreparedImage } from "../src/ports";
import { type Stored, storageCutAtEachPlace, storedDrafts } from "./stored-drafts";

const CARD = "reply:wsp_1";
const WORDS = "Fix the login.";
const NOTES: AttachedFile = {
  path: "/Users/me/notes.md",
  name: "notes.md",
  size: 10,
  directory: false,
  exists: true,
};
const picture = (data: string): PreparedImage => ({
  mediaType: "image/png",
  data,
  width: 8,
  height: 8,
});
const settled = async () => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve));
};

/** The session host: what it was given, by number, and what it says became of each. */
function sessionHost(says: Record<string, ReplyOutcome> = {}) {
  const given: { text: string; messageId: string | undefined; images: number }[] = [];
  const asked: string[] = [];
  const carrier: Carrier = {
    send: (text, images, numbering) => {
      given.push({ text, messageId: numbering?.first, images: images.length });
      return Promise.resolve();
    },
    check: async (messageId) => {
      asked.push(messageId);
      return (
        says[messageId] ??
        (given.some((message) => message.messageId === messageId) ? "written" : "absent")
      );
    },
  };
  return { given, asked, carrier, texts: () => given.map(({ text }) => text) };
}

/** An app over `drafts` with its reply card, put together as the Composer does. */
async function app(drafts: Drafts, now = 10_000) {
  const waits: (() => void)[] = [];
  const outbox = new ReplyOutbox(drafts, CARD, {
    now: () => now,
    after: (run) => void waits.push(run),
  });
  const attachments = new Attachments(
    {
      images: { prepare: async () => picture("unused") },
      files: {
        pasted: async () => [],
        describe: async (paths) => paths.map((path) => ({ ...NOTES, path })),
        readImage: async () => new Blob([]),
      },
      preview: () => ({ url: "blob:1", release: () => undefined }),
      drafts,
      adding: async () => null,
    },
    { key: CARD },
  );
  attachments.follow(CARD);
  let sent = 0;
  const words = () => drafts.read(CARD);
  const leave = () => {
    const text = words();
    const { images, files, lent } = attachments.take(CARD);
    drafts.write(CARD, "");
    outbox.post({
      key: `sending_${(sent += 1)}`,
      text: withAttachedFiles(
        text.trim(),
        files.map(({ path }) => path),
      ),
      marks: [],
      card: { words: text, images, files },
      lent,
    });
  };
  const stop = outbox.store.subscribe(({ recall }) => {
    if (recall !== null && outbox.recalls()) leave();
  });
  await settled();
  return {
    outbox,
    waits: () => waits.splice(0).forEach((run) => run()),
    type: (text: string) => {
      drafts.write(CARD, text);
      outbox.cardChanged();
    },
    attach: async (images: PreparedImage[], files: AttachedFile[]) => {
      attachments.restore(CARD, { images, files });
      await settled();
      outbox.cardChanged();
      await settled();
    },
    open: async (carrier: Carrier) => {
      outbox.connect(carrier);
      await settled();
    },
    send: leave,
    end: stop,
    shown: () => ({
      words: words(),
      images: attachments.held(CARD).images.length,
      files: attachments.held(CARD).files.length,
    }),
    onItsWay: () =>
      outbox.store
        .getState()
        .replies.filter(({ stage }) => stage !== "sent")
        .map(({ text }) => text),
  };
}

const EMPTY = { words: "", images: 0, files: 0 };

/** What the disk has at each moment around a press whose message goes to `host`. */
async function killedAround(
  fill: (card: Awaited<ReturnType<typeof app>>) => Promise<void>,
  host = sessionHost(),
) {
  const { drafts, cuts } = storageCutAtEachPlace();
  const card = await app(drafts);
  await card.open(host.carrier);
  await fill(card);
  drafts.save();
  const whole = card.shown();
  const typed = cuts.length - 1;
  card.send();
  await settled();
  drafts.save();
  return { host, whole, disks: cuts.slice(typed) };
}

describe("a card whose app was killed right after the press", () => {
  it.each([
    ["words", async (card: Awaited<ReturnType<typeof app>>) => card.type(WORDS)],
    [
      "words, images, and a file",
      async (card: Awaited<ReturnType<typeof app>>) => {
        card.type(WORDS);
        await card.attach([picture("aaaa"), picture("bbbb")], [NOTES]);
      },
    ],
    ["images alone", (card: Awaited<ReturnType<typeof app>>) => card.attach([picture("aaaa")], [])],
  ])("does not hold what the agent has, wherever the disk stood: %s", async (_, fill) => {
    const { host, disks } = await killedAround(fill);
    expect(host.given).toHaveLength(1);
    expect(disks.length).toBeGreaterThan(2);
    for (const disk of disks) {
      const { drafts } = storageCutAtEachPlace(disk);
      const next = await app(drafts);
      await next.open(host.carrier);
      next.waits();
      await settled();
      expect(next.shown()).toEqual(EMPTY);
      expect(next.onItsWay()).toEqual([]);
      expect(next.outbox.takeReturned()).toBeNull();
      drafts.save();
      expect(new HeldReplies(drafts, CARD).read()).toEqual([]);
      next.end();
    }
    expect(host.given).toHaveLength(1);
  });

  it("holds what the agent never got, wherever the disk stood", async () => {
    const host = sessionHost();
    const { whole, disks } = await killedAround(
      async (card) => {
        card.type(WORDS);
        await card.attach([picture("aaaa")], [NOTES]);
      },
      { ...host, carrier: { ...host.carrier, send: () => new Promise(() => undefined) } },
    );
    for (const disk of disks) {
      const { drafts } = storageCutAtEachPlace(disk);
      const next = await app(drafts);
      await next.open(sessionHost().carrier);
      const back = next.outbox.takeReturned();
      // It never left the card, or comes back to it, without a word about the agent.
      if (back === null) expect(next.shown()).toEqual(whole);
      else {
        expect(back.cause).toEqual({ kind: "not_sent" });
        expect(back.replies.map(({ card }) => card.words)).toEqual([WORDS]);
      }
      next.end();
    }
  });

  it("does not hold an earlier version of the words the agent has", async () => {
    const { drafts, cuts } = storageCutAtEachPlace();
    const host = sessionHost();
    const card = await app(drafts);
    await card.open(host.carrier);
    card.type("Fix the");
    drafts.save();
    const early = cuts.at(-1)!;
    card.type(WORDS);
    card.send();
    await settled();
    const next = await app(storageCutAtEachPlace(early).drafts);
    expect(next.shown().words).toBe("Fix the");
    await next.open(host.carrier);
    expect(next.shown()).toEqual(EMPTY);
    expect(host.texts()).toEqual([WORDS]);
  });
});

/** The disk of an app that ended with `WORDS` in the card, and the number they have. */
async function leftInCard(): Promise<{ disk: Stored; messageId: string }> {
  const drafts = storedDrafts();
  const card = await app(drafts);
  await card.open(sessionHost().carrier);
  card.type(WORDS);
  drafts.save();
  return { disk: drafts.stored, messageId: storedNumber(drafts, CARD)!.messageId };
}

describe("what the card held when the app ended", () => {
  it("stays there quietly when it was never sent, and goes out once", async () => {
    const { disk, messageId } = await leftInCard();
    const host = sessionHost();
    const next = await app(storedDrafts(disk));
    await next.open(host.carrier);
    next.waits();
    expect(host.asked).toEqual([messageId]);
    expect(next.shown().words).toBe(WORDS);
    expect(next.outbox.takeReturned()).toBeNull();
    next.send();
    await settled();
    expect(host.given).toEqual([{ text: WORDS, messageId, images: 0 }]);
  });

  it("goes out with another number after the session host gave it back", async () => {
    const { disk, messageId } = await leftInCard();
    const host = sessionHost({ [messageId]: "returned" });
    const next = await app(storedDrafts(disk));
    await next.open(host.carrier);
    expect(next.shown().words).toBe(WORDS);
    expect(next.outbox.takeReturned()).toBeNull();
    next.send();
    await settled();
    expect(host.texts()).toEqual([WORDS]);
    expect(host.given[0]?.messageId).not.toBe(messageId);
  });

  it("stays there with the line that nobody knows, once", async () => {
    const { disk, messageId } = await leftInCard();
    const host = sessionHost({ [messageId]: "unknown" });
    const drafts = storedDrafts(disk);
    const next = await app(drafts);
    await next.open(host.carrier);
    expect(next.shown().words).toBe(WORDS);
    expect(next.outbox.takeReturned()).toEqual({
      replies: [],
      cause: { kind: "unsure" },
      lent: [],
    });
    next.send();
    await settled();
    expect(host.given[0]?.messageId).not.toBe(messageId);
  });

  it("leaves for the replies on their way while the session host waits to know", async () => {
    const { disk, messageId } = await leftInCard();
    let answer: (outcome: ReplyOutcome) => void = () => undefined;
    const known = new Promise<ReplyOutcome>((resolve) => (answer = resolve));
    const host = sessionHost();
    const next = await app(storedDrafts(disk));
    await next.open({ ...host.carrier, check: () => known });
    expect(next.shown().words).toBe(WORDS);
    next.waits();
    expect(next.shown()).toEqual(EMPTY);
    expect(next.onItsWay()).toEqual([WORDS]);
    expect(next.outbox.store.getState().replies[0]).toMatchObject({ messageId, held: true });
    answer("written");
    await settled();
    expect(next.onItsWay()).toEqual([]);
    expect(host.given).toEqual([]);
  });

  it.each([
    ["written", 0],
    ["absent", 1],
    ["returned", 1],
  ] as const)("is sent before the answer: %s sends it %i times", async (outcome, times) => {
    const { disk, messageId } = await leftInCard();
    let answer: (outcome: ReplyOutcome) => void = () => undefined;
    const known = new Promise<ReplyOutcome>((resolve) => (answer = resolve));
    const host = sessionHost();
    const next = await app(storedDrafts(disk));
    await next.open({ ...host.carrier, check: () => known });
    next.send();
    await settled();
    expect(host.given).toEqual([]);
    answer(outcome);
    await settled();
    expect(host.texts()).toEqual(Array.from({ length: times }, () => WORDS));
    expect(host.given.some((message) => message.messageId === messageId)).toBe(false);
    expect(next.outbox.takeReturned()).toBeNull();
    next.waits();
    expect(next.shown()).toEqual(EMPTY);
  });

  it("stays when the person changed it before the answer, which is another message", async () => {
    const { disk, messageId } = await leftInCard();
    let answer: (outcome: ReplyOutcome) => void = () => undefined;
    const known = new Promise<ReplyOutcome>((resolve) => (answer = resolve));
    const host = sessionHost();
    const next = await app(storedDrafts(disk));
    await next.open({ ...host.carrier, check: () => known });
    next.type(`${WORDS} And the header.`);
    answer("written");
    await settled();
    next.waits();
    expect(next.shown().words).toBe(`${WORDS} And the header.`);
    next.send();
    await settled();
    expect(host.texts()).toEqual([`${WORDS} And the header.`]);
    expect(host.given[0]?.messageId).not.toBe(messageId);
  });

  it("stays when an older version changed it, which stores no number", async () => {
    const { disk, messageId } = await leftInCard();
    disk.words.set(CARD, "Written in the older version.");
    const host = sessionHost({ [messageId]: "written" });
    const next = await app(storedDrafts(disk));
    await next.open(host.carrier);
    next.waits();
    expect(host.asked).toEqual([]);
    expect(next.shown().words).toBe("Written in the older version.");
  });

  it("is asked after again when the session host could not be reached", async () => {
    const { disk } = await leftInCard();
    const next = await app(storedDrafts(disk));
    const check = vi.fn(() => Promise.reject(new Error("session_host_unavailable")));
    await next.open({ ...sessionHost().carrier, check });
    next.waits();
    expect(next.shown().words).toBe(WORDS);
    await next.open({ ...sessionHost().carrier, check: async () => "written" });
    expect(check).toHaveBeenCalledTimes(1);
    expect(next.shown()).toEqual(EMPTY);
  });

  it("gives up only once the session host can be asked", async () => {
    const { disk } = await leftInCard();
    const next = await app(storedDrafts(disk));
    await next.open({ ...sessionHost().carrier, check: undefined });
    next.waits();
    expect(next.shown().words).toBe(WORDS);
  });
});

describe("the number of a card", () => {
  it("is stored with the first save of its words, and forgotten with them", async () => {
    const { drafts, cuts } = storageCutAtEachPlace();
    const card = await app(drafts);
    await card.open(sessionHost().carrier);
    card.type("F");
    card.type(WORDS);
    drafts.save();
    expect(storedNumber(storageCutAtEachPlace(cuts.at(-1)).drafts, CARD)).not.toBeNull();
    card.type("");
    drafts.save();
    expect([...cuts.at(-1)!.words.keys()]).toEqual([]);
  });

  it("is another one for the next message, also one that says the same", async () => {
    const host = sessionHost();
    const card = await app(storedDrafts());
    await card.open(host.carrier);
    for (let time = 0; time < 2; time += 1) {
      card.type(WORDS);
      card.send();
      await settled();
    }
    expect(host.texts()).toEqual([WORDS, WORDS]);
    expect(new Set(host.given.map(({ messageId }) => messageId)).size).toBe(2);
  });

  it("is drawn for words that stood in the card before the session host could be asked", async () => {
    const drafts = storedDrafts();
    const card = await app(drafts);
    card.type(WORDS);
    expect(storedNumber(drafts, CARD)).toBeNull();
    await card.open(sessionHost().carrier);
    expect(storedNumber(drafts, CARD)).not.toBeNull();
  });

  it("dates the message from when the card took it, so its copy is found", async () => {
    const { disk } = await leftInCard();
    const next = await app(storedDrafts(disk), 90_000);
    await next.open({ ...sessionHost().carrier, check: () => new Promise(() => undefined) });
    next.waits();
    expect(next.outbox.store.getState().replies[0]?.sentAtMs).toBe(10_000);
  });
});
