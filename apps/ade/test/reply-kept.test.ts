// A reply between its card and the replies on their way (Lervo ADE sessions, "Keeping"): wherever the
// app ends, the next one has its words, images, and files once. The card's parts are the app's own.
import { describe, expect, it } from "vitest";

import { Attachments } from "../src/features/conversation/model/attachments";
import { withAttachedFiles } from "../src/features/conversation/model/message-files";
import { joinedWords } from "../src/features/conversation/model/joined-words";
import { ReplyOutbox } from "../src/features/conversation/model/reply-outbox";
import type { AttachedFile, Drafts, PreparedImage } from "../src/ports";
import { storageCutAtEachPlace, type Stored } from "./stored-drafts";

const CARD = "reply:wsp_1";
const picture = (data: string): PreparedImage => ({
  mediaType: "image/png",
  data,
  width: 8,
  height: 8,
});
const NOTES: AttachedFile = {
  path: "/Users/me/notes.md",
  name: "notes.md",
  size: 10,
  directory: false,
  exists: true,
};
const WORDS = "Fix the login. ".repeat(40).trim();
const WHOLE = { words: WORDS, images: ["aaaa", "bbbb"], files: [NOTES.path] };
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A conversation's reply card over `drafts`, put together as the Composer does. */
async function open(drafts: Drafts) {
  const outbox = new ReplyOutbox(drafts, CARD, { now: Date.now, after: () => undefined });
  const words = () => drafts.read(CARD);
  const attachments = new Attachments(
    {
      images: { prepare: async () => picture("unus") },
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
  await settled();
  return {
    outbox,
    attachments,
    type: (text: string) => drafts.write(CARD, text),
    send: () => {
      const text = words();
      const { images, files, lent } = attachments.take(CARD);
      drafts.write(CARD, "");
      outbox.post({
        key: "sending_1",
        text: withAttachedFiles(
          text,
          files.map(({ path }) => path),
        ),
        marks: [],
        card: { words: text, images, files },
        lent,
      });
    },
    /** A session host that never saw the reply, so it comes back to the card. */
    comesBack: async () => {
      outbox.connect({ send: () => new Promise(() => undefined), check: async () => "absent" });
      for (let turn = 0; turn < 5; turn += 1) await settled();
      const back = outbox.takeReturned();
      if (back === null) return;
      const cards = back.replies.map(({ card }) => card);
      drafts.write(CARD, joinedWords([...cards.map((card) => card.words), words()]));
      attachments.restore(
        CARD,
        {
          images: cards.flatMap(({ images }) => images),
          files: cards.flatMap(({ files }) => files),
        },
        back.lent,
      );
      await settled();
    },
    onItsWay: () => outbox.store.getState().replies.map(({ card }) => card.words),
    shown: () => {
      const { images, files } = attachments.held(CARD);
      return {
        words: words(),
        images: images.map(({ image }) => image?.data),
        files: files.map(({ file }) => file.path),
      };
    },
  };
}

/** A storage of `room` characters with a card whose words, images, and file are all stored. */
async function written(room?: (used: number) => number) {
  const write = async (at: ReturnType<typeof storageCutAtEachPlace>) => {
    const card = await open(at.drafts);
    card.type(WORDS);
    card.attachments.restore(CARD, { images: [picture("aaaa"), picture("bbbb")], files: [NOTES] });
    await settled();
    at.drafts.save();
    return { ...at, card };
  };
  const roomy = await write(storageCutAtEachPlace());
  if (room === undefined) return roomy;
  const from = roomy.cuts.at(-1)!;
  const used = [...from.words].flat().join("").length;
  const full = storageCutAtEachPlace(from, room(used));
  return { ...full, card: await open(full.drafts) };
}

/** What the card of an app that starts from `cut` shows once a reply on its way came back. */
async function after(cut: Stored) {
  const card = await open(storageCutAtEachPlace(cut).drafts);
  await card.comesBack();
  return card.shown();
}

describe("a reply whose app ends between two places it writes", () => {
  it("is there whole and once, wherever the press was cut off", async () => {
    const { drafts, cuts, card } = await written();
    cuts.length = 0;
    card.send();
    await settled();
    drafts.save();
    expect(cuts.length).toBeGreaterThan(4);
    for (const cut of cuts) {
      const card = await open(storageCutAtEachPlace(cut).drafts);
      // What is on its way is not in the card as well, where it could be sent again.
      if (card.onItsWay().length > 0)
        expect(card.shown()).toEqual({ words: "", images: [], files: [] });
      expect(await after(cut)).toEqual(WHOLE);
    }
  });

  it.each([
    ["words", { type: "Fix the logout.", images: [], files: [] }],
    ["images", { type: WORDS, images: [picture("cccc")], files: [] }],
    ["files", { type: WORDS, images: [], files: [{ ...NOTES, path: "/Users/me/more.md" }] }],
  ])("leaves the card the next message, whose %s are its own", async (_, next) => {
    const { drafts, cuts, card } = await written();
    card.send();
    await settled();
    card.type(next.type);
    card.attachments.restore(CARD, next);
    await settled();
    drafts.save();
    const again = await open(storageCutAtEachPlace(cuts.at(-1)).drafts);
    expect(again.onItsWay()).toEqual([WORDS]);
    expect(again.shown()).toEqual({
      words: next.type,
      images: next.images.map(({ data }) => data),
      files: next.files.map(({ path }) => path),
    });
  });

  it.each([
    ["", true],
    [" while its images could not be read", false],
  ])("is there whole and once, wherever its return was cut off%s", async (_, readable) => {
    const first = await written();
    first.card.send();
    await settled();
    const { drafts, cuts } = storageCutAtEachPlace(first.cuts.at(-1));
    const card = await open(readable ? drafts : { ...drafts, readImages: async () => null });
    card.type("Then the header");
    drafts.save();
    cuts.length = 0;
    await card.comesBack();
    drafts.save();
    expect(cuts.length).toBeGreaterThan(4);
    const words = `${WORDS}\n\nThen the header`;
    for (const cut of cuts) expect(await after(cut)).toEqual({ ...WHOLE, words });
  });

  it("is there in a storage with little or no room beside the draft", async () => {
    for (let spare = 0; spare <= 400; spare += 20) {
      const { drafts, cuts, card } = await written((used) => used + spare);
      card.send();
      await settled();
      drafts.save();
      expect(await after(cuts.at(-1)!), `${spare} to spare`).toEqual(WHOLE);
    }
  });
});
