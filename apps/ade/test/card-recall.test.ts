// What a reply card held when the app was killed (Lervo ADE sessions, "Between two places"). The
// webview answers that a draft is stored before the disk has it, so the next app can find the card
// as it was before the press that sent it, while the agent has the words.
import { describe, expect, it, vi } from "vitest";

import { withAttachedFiles } from "../src/features/conversation/model/message-files";
import { recordedFiles, recordFiles } from "../src/features/conversation/model/kept-files";
import { recordedImages, recordImages } from "../src/features/conversation/model/kept-images";
import { HeldReplies } from "../src/features/conversation/model/held-replies";
import { Attachments } from "../src/features/conversation/model/attachments";
import { storedNumber } from "../src/features/conversation/model/card-number";
import { ReplyOutbox } from "../src/features/conversation/model/reply-outbox";
import type { Carrier, ReplyOutcome } from "../src/features/conversation/model/reply-sending";
import type { AttachedFile, Drafts, PreparedImage } from "../src/ports";
import { type Stored, storageCutAtEachPlace, storedDrafts, wordsIn } from "./stored-drafts";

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
  const waits: { run: () => void; ms: number }[] = [];
  const outbox = new ReplyOutbox(drafts, CARD, {
    now: () => now,
    after: (run, ms) => void waits.push({ run, ms }),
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
    /** Lets the clock pass, by `ms` when only that much of it does. */
    waits: (ms = Infinity) => {
      const due = waits.filter((wait) => wait.ms <= ms);
      waits.splice(0, waits.length, ...waits.filter((wait) => wait.ms > ms));
      for (const { run } of due) run();
    },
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
    const renewed = storedNumber(drafts, CARD);
    expect(renewed).not.toBeNull();
    expect(renewed?.messageId).not.toBe(messageId);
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
    next.waits(900);
    expect(next.shown().words).toBe(WORDS);
    next.waits(1_000);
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
    // A number the session host never saw stays the message's own; one it gave back is used up.
    expect(host.given.some((message) => message.messageId === messageId)).toBe(
      outcome === "absent",
    );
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

/** The disk of an app that ended with `WORDS`, two images, and a file in the card. */
async function leftWithAttachments(): Promise<Stored> {
  const drafts = storedDrafts();
  const card = await app(drafts);
  await card.open(sessionHost().carrier);
  card.type(WORDS);
  await card.attach([picture("aaaa"), picture("bbbb")], [NOTES]);
  drafts.save();
  return drafts.stored;
}

/** A session host the agent has everything from. */
const HAS_ALL: Carrier = { ...sessionHost().carrier, check: async () => "written" };

/** An answer that comes when the test says so. */
function later() {
  let answer: (outcome: ReplyOutcome) => void = () => undefined;
  const known = new Promise<ReplyOutcome>((resolve) => (answer = resolve));
  return { answer: (outcome: ReplyOutcome) => answer(outcome), check: () => known };
}

describe("what the card held, changed and changed back", () => {
  const backAgain = (card: Awaited<ReturnType<typeof app>>) => {
    card.type(`${WORDS}x`);
    card.type(WORDS);
  };

  it("is asked after also when that was before the session host could be asked", async () => {
    const { disk, messageId } = await leftInCard();
    const host = sessionHost({ [messageId]: "written" });
    const next = await app(storedDrafts(disk));
    await next.open({ ...host.carrier, check: undefined });
    backAgain(next);
    await next.open(host.carrier);
    expect(host.asked).toEqual([messageId]);
    next.send();
    await settled();
    expect(host.given).toEqual([]);
    expect(next.outbox.takeReturned()).toBeNull();
  });

  it.each([
    ["written", 0],
    ["absent", 1],
  ] as const)("is sent before the answer: %s sends it %i times", async (outcome, times) => {
    const { disk, messageId } = await leftInCard();
    const { answer, check } = later();
    const host = sessionHost();
    const drafts = storedDrafts(disk);
    const next = await app(drafts);
    await next.open({ ...host.carrier, check });
    backAgain(next);
    expect(storedNumber(drafts, CARD)?.messageId).toBe(messageId);
    next.send();
    answer(outcome);
    await settled();
    expect(host.given.map((message) => message.messageId)).toEqual(
      Array.from({ length: times }, () => messageId),
    );
  });

  it("stays until it is sent, which sends nothing when the agent has it", async () => {
    const { disk } = await leftInCard();
    const host = sessionHost();
    const next = await app(storedDrafts(disk));
    const { answer, check } = later();
    await next.open({ ...host.carrier, check });
    next.type(`${WORDS}x`);
    answer("written");
    await settled();
    next.type(WORDS);
    expect(next.shown().words).toBe(WORDS);
    next.send();
    await settled();
    expect(host.given).toEqual([]);
    expect(next.onItsWay()).toEqual([]);
    expect(next.outbox.takeReturned()).toBeNull();
  });

  it("says that nobody knows only when it is sent", async () => {
    const { disk, messageId } = await leftInCard();
    const host = sessionHost({ [messageId]: "unknown" });
    const next = await app(storedDrafts(disk));
    await next.open({ ...host.carrier, check: undefined });
    backAgain(next);
    await next.open(host.carrier);
    expect(next.outbox.takeReturned()).toBeNull();
    next.send();
    await settled();
    expect(host.given).toEqual([]);
    expect(next.outbox.takeReturned()?.cause).toEqual({ kind: "unsure" });
  });

  const NEW = `${WORDS} And the header.`;
  it.each(
    (["written", "absent", "returned", "unknown", "slow"] as const).flatMap((outcome) =>
      ["", `${WORDS}x`, "F"].map((first) => [outcome, first] as const),
    ),
  )("keeps new words that begin with it, key by key: %s, after %j", async (outcome, first) => {
    const { disk } = await leftInCard();
    const host = sessionHost();
    const next = await app(storedDrafts(disk));
    const { answer, check } = later();
    await next.open({ ...host.carrier, check });
    next.type(first);
    if (outcome === "slow") next.waits(1_000);
    else answer(outcome);
    await settled();
    for (let end = 1; end <= NEW.length; end += 1) {
      next.type(NEW.slice(0, end));
      expect(next.shown().words).toBe(NEW.slice(0, end));
    }
    expect(next.outbox.takeReturned()).toBeNull();
    next.send();
    await settled();
    expect(host.texts()).toEqual([NEW]);
  });

  it.each([true, false])(
    "is a message of its own when written anew, answered %s",
    async (known) => {
      const { disk, messageId } = await leftInCard();
      const host = sessionHost();
      const next = await app(storedDrafts(disk));
      const { answer, check } = later();
      await next.open({ ...host.carrier, check });
      if (known) answer("written");
      next.type("");
      await settled();
      next.type(WORDS);
      answer("written");
      await settled();
      expect(next.shown().words).toBe(WORDS);
      next.send();
      await settled();
      expect(host.texts()).toEqual([WORDS]);
      expect(host.given[0]?.messageId).not.toBe(messageId);
    },
  );

  it("does not lend its number to other words that leave instead", async () => {
    const { disk, messageId } = await leftInCard();
    const host = sessionHost();
    const next = await app(storedDrafts(disk));
    const { answer, check } = later();
    await next.open({ ...host.carrier, check });
    next.type("Something else.");
    next.send();
    answer("written");
    next.type(WORDS);
    await settled();
    expect(next.shown().words).toBe(WORDS);
    expect(host.texts()).toEqual(["Something else."]);
    expect(host.given[0]?.messageId).not.toBe(messageId);
  });
});

describe("a second app that is killed too", () => {
  it("does not hold words that were sent before the answer, wherever the disk stood", async () => {
    const before = storageCutAtEachPlace();
    const first = await app(before.drafts);
    await first.open(sessionHost().carrier);
    first.type(WORDS);
    before.drafts.save();
    const disk = before.cuts.at(-1)!;
    const host = sessionHost();
    const { drafts, cuts } = storageCutAtEachPlace(disk);
    const next = await app(drafts);
    const { answer, check } = later();
    await next.open({ ...host.carrier, check });
    next.send();
    answer("absent");
    await settled();
    drafts.save();
    expect(host.texts()).toEqual([WORDS]);
    expect(cuts.length).toBeGreaterThan(2);
    for (const cut of [disk, ...cuts]) {
      const last = await app(storageCutAtEachPlace(cut).drafts);
      await last.open(host.carrier);
      expect(last.shown()).toEqual(EMPTY);
      expect(last.outbox.takeReturned()).toBeNull();
      last.end();
    }
    expect(host.texts()).toEqual([WORDS]);
  });
});

describe("what the card is to give up", () => {
  it("is over at once when the agent has it: nothing is asked or stored again", async () => {
    const { disk, messageId } = await leftInCard();
    const host = sessionHost({ [messageId]: "written" });
    const drafts = storedDrafts(disk);
    const next = await app(drafts);
    await next.open(host.carrier);
    expect(host.asked).toEqual([messageId]);
    expect(wordsIn(drafts.stored)).toEqual([]);
  });

  it("is asked after once while the answer is on its way", async () => {
    const { disk } = await leftInCard();
    const next = await app(storedDrafts(disk));
    const check = vi.fn(() => new Promise<ReplyOutcome>(() => undefined));
    await next.open({ ...sessionHost().carrier, check });
    await next.open({ ...sessionHost().carrier, check });
    expect(check).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["words", (drafts: Drafts) => drafts.write(CARD, `${WORDS} Now.`)],
    ["files", (drafts: Drafts) => void recordFiles(drafts, CARD, [])],
    [
      "images",
      (drafts: Drafts) =>
        recordImages(drafts, CARD, [...recordedImages(drafts, CARD), "0 another"]),
    ],
  ])("is not what the card holds once its %s are others", async (_, change) => {
    const drafts = storedDrafts(await leftWithAttachments());
    const next = await app(drafts);
    // The card is still preparing something, so it does not leave yet.
    next.end();
    await next.open(HAS_ALL);
    expect(next.outbox.recalls()).toBe(true);
    change(drafts);
    expect(next.outbox.recalls()).toBe(false);
    next.outbox.cardChanged();
    expect(next.outbox.store.getState().recall).toBeNull();
  });

  it("is still what the card holds when an image of it could not be brought back", async () => {
    const drafts = storedDrafts(await leftWithAttachments());
    const next = await app(drafts);
    next.end();
    await next.open(HAS_ALL);
    recordImages(drafts, CARD, recordedImages(drafts, CARD).slice(1));
    next.outbox.cardChanged();
    expect(next.outbox.recalls()).toBe(true);
  });

  it("is told of no longer once it left", async () => {
    const { disk } = await leftInCard();
    const next = await app(storedDrafts(disk));
    await next.open(HAS_ALL);
    expect(next.shown()).toEqual(EMPTY);
    expect(next.outbox.store.getState().recall).toBeNull();
  });

  it("does not take the place of a reply that came back before it", async () => {
    const { disk, messageId } = await leftInCard();
    const drafts = storedDrafts(disk);
    const before = await app(drafts);
    const never = { ...sessionHost().carrier, send: () => new Promise<void>(() => undefined) };
    await before.open({ ...never, check: async () => "absent" });
    before.type("An earlier reply.");
    before.send();
    await settled();
    before.type(WORDS);
    drafts.save();
    const number = storedNumber(drafts, CARD)!.messageId;
    expect(number).not.toBe(messageId);

    const next = await app(storedDrafts(drafts.stored));
    let answer: (outcome: ReplyOutcome) => void = () => undefined;
    const known = new Promise<ReplyOutcome>((resolve) => (answer = resolve));
    await next.open({
      ...never,
      check: async (asked) => (asked === number ? known : "absent"),
    });
    answer("unknown");
    await settled();
    const back = next.outbox.takeReturned();
    expect(back?.replies.map(({ text }) => text)).toEqual(["An earlier reply."]);
    expect(back?.cause).toEqual({ kind: "unsure" });
  });
});

describe("the number of a card", () => {
  it.each([
    ["words of one length", (drafts: Drafts) => drafts.write(CARD, "Fix the logon.")],
    ["files", (drafts: Drafts) => void recordFiles(drafts, CARD, [])],
    ["images", (drafts: Drafts) => recordImages(drafts, CARD, [])],
  ])("is not that of other %s an older version left there", async (_, change) => {
    const drafts = storedDrafts(await leftWithAttachments());
    expect(recordedFiles(drafts, CARD)).toHaveLength(1);
    expect(storedNumber(drafts, CARD)).not.toBeNull();
    change(drafts);
    expect(storedNumber(drafts, CARD)).toBeNull();
  });

  it("is its own: another conversation's card with the same words has none", async () => {
    const drafts = storedDrafts((await leftInCard()).disk);
    drafts.write("reply:wsp_2", WORDS);
    expect(storedNumber(drafts, "reply:wsp_2")).toBeNull();
  });

  it("is on the disk with the images as soon as they are", async () => {
    const { drafts, cuts } = storageCutAtEachPlace();
    const card = await app(drafts);
    await card.open(sessionHost().carrier);
    await card.attach([picture("aaaa")], []);
    const disk = storageCutAtEachPlace(cuts.at(-1)).drafts;
    expect(recordedImages(disk, CARD)).toHaveLength(1);
    expect(storedNumber(disk, CARD)).not.toBeNull();
  });

  it("is none for a card of blanks, and another one after it", async () => {
    const drafts = storedDrafts();
    const card = await app(drafts);
    await card.open(sessionHost().carrier);
    card.type(WORDS);
    const first = storedNumber(drafts, CARD)!.messageId;
    card.type("  ");
    expect(storedNumber(drafts, CARD)).toBeNull();
    card.type(WORDS);
    expect(storedNumber(drafts, CARD)?.messageId).not.toBe(first);
  });

  it("goes with the content it left with", async () => {
    const drafts = storedDrafts();
    const card = await app(drafts);
    await card.open(sessionHost().carrier);
    card.type(WORDS);
    card.send();
    // The very same words, before anything else was stored for the card.
    drafts.write(CARD, WORDS);
    expect(storedNumber(drafts, CARD)).toBeNull();
  });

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
