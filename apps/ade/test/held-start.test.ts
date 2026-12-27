// A start the app's end cut off (Lervo ADE sessions, "Keeping"): the start, the card's draft, and
// its attachments are the app's own; the Mac's store is a map a second app starts from.
import { afterEach, expect, it } from "vitest";

import { Attachments } from "../src/features/conversation/model/attachments";
import { bindStartDraft } from "../src/features/start/model/draft";
import { startWork } from "../src/features/start/model/start";
import { useStartStore } from "../src/features/start/model/store";
import { useWorkspaceStore } from "../src/features/workspaces";
import { type AttachedFile, type Drafts, type PreparedImage, RequestFailure } from "../src/ports";
import { storedDrafts } from "./stored-drafts";

const START = "start";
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
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

let ends: (() => void)[] = [];
const reset = () => {
  for (const end of ends) end();
  ends = [];
  for (const store of [useStartStore, useWorkspaceStore])
    store.setState(store.getInitialState() as never);
};
afterEach(reset);

type Saved = ReturnType<typeof storedDrafts>;

/** The start card of an app that starts from what `drafts` holds. */
async function app(drafts: Drafts) {
  ends.push(bindStartDraft(drafts));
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
    { key: START },
  );
  ends.push(attachments.follow(START));
  await settled();
  const type = (instruction: string) =>
    useStartStore.setState((store) => ({ draft: { ...store.draft, instruction }, error: null }));
  return {
    attachments,
    type,
    /** Presses Start, with a core that does what `answer` does. */
    start: (answer: () => Promise<unknown>) => {
      const taken = attachments.take(START);
      const commands = {
        run: (name: string) =>
          name === "workspace.start"
            ? answer()
            : Promise.resolve({ workspaces: [], repositories: [], commands: [] }),
      };
      return startWork(
        { commands: commands as never, drafts },
        { ...useStartStore.getState().draft, repository: "/repo" },
        "web",
        taken.images,
        taken.files,
        false,
        taken.lent,
      );
    },
    shown: () => {
      const { images, files } = attachments.held(START);
      const { draft, error } = useStartStore.getState();
      return {
        words: draft.instruction,
        images: images.map(({ image }) => image?.data),
        files: files.map(({ file }) => file.path),
        code: error?.code ?? null,
        notice: attachments.store.getState().notice,
      };
    },
  };
}

/** Ends the app at once and starts it again from what is stored now. */
async function again(saved: Saved) {
  const { words, images } = saved.stored;
  const next = storedDrafts({ words: new Map(words), images: new Map(images) });
  await settled(); // What the ended app still had to do reaches neither store of the next one.
  reset();
  return { drafts: next, ...(await app(next)) };
}

const never = () => new Promise<never>(() => undefined);
const SENT = {
  words: "Fix the login",
  images: ["aaaa", "bbbb"],
  files: [NOTES.path],
  code: "start_interrupted",
  notice: null,
};

/** An app whose person wrote the instruction with two images and a file, all stored. */
async function written() {
  const drafts = storedDrafts();
  const card = await app(drafts);
  card.type(SENT.words);
  card.attachments.restore(START, { images: [picture("aaaa"), picture("bbbb")], files: [NOTES] });
  await settled();
  return { drafts, card };
}

it("is back in the card whole, and says that its work may exist", async () => {
  const { drafts, card } = await written();
  void card.start(never);
  // The app ends in the press itself, before anything else ran.
  const next = await again(drafts);
  expect(next.shown()).toEqual(SENT);
});

it("leaves the card in the press, so a second press finds nothing to start", async () => {
  const { card } = await written();
  void card.start(never);
  expect(card.shown()).toMatchObject({ words: "", images: [], files: [] });
  expect(useStartStore.getState().pending?.images).toHaveLength(2);
});

it("is back when the app ends later, and still says so after a second end", async () => {
  const { drafts, card } = await written();
  void card.start(never);
  await settled();
  expect(card.shown()).toMatchObject({ words: "", images: [], files: [] });
  const second = await again(drafts);
  expect(second.shown()).toEqual(SENT);
  // The card alone holds it now, and that the person has not acted yet.
  expect([...second.drafts.stored.words.values()].filter((text) => text === SENT.words)).toEqual([
    SENT.words,
  ]);
  const third = await again(second.drafts);
  expect(third.shown()).toEqual(SENT);
});

it("says so until the person acts, and not after", async () => {
  const { drafts, card } = await written();
  void card.start(never);
  const next = await again(drafts);
  next.type("Fix the login page");
  expect(next.shown().code).toBeNull();
  next.drafts.save();
  const last = await again(next.drafts);
  expect(last.shown()).toEqual({ ...SENT, words: "Fix the login page", code: null });
});

it("comes back with every other start cut off, and what was written since", async () => {
  const { drafts, card } = await written();
  void card.start(never);
  await settled();
  card.type("Then the header");
  card.attachments.restore(START, { images: [picture("cccc")], files: [NOTES] });
  await settled();
  void card.start(never);
  await settled();
  card.type("And the footer");
  drafts.save();
  const next = await again(drafts);
  expect(next.shown()).toEqual({
    ...SENT,
    words: "Fix the login\n\nThen the header\n\nAnd the footer",
    images: ["aaaa", "bbbb", "cccc"],
  });
});

it("leaves nothing stored once the work exists", async () => {
  const { drafts, card } = await written();
  await card.start(async () => ({ workspaceId: "wsp_1" }));
  await settled();
  expect([...drafts.stored.images.keys()]).toEqual([]);
  expect([...drafts.stored.words.values()]).toEqual([]);
  const next = await again(drafts);
  expect(next.shown()).toEqual({ words: "", images: [], files: [], code: null, notice: null });
});

it("returns from a start that failed once, without that code", async () => {
  const { drafts, card } = await written();
  await card.start(() => Promise.reject(new RequestFailure("application_timeout")));
  const { returnedImages, returnedFiles, returnedHold, error } = useStartStore.getState();
  expect(error?.code).toBe("application_timeout");
  // What the start screen does with a start that came back.
  card.attachments.restore(START, { images: returnedImages, files: returnedFiles }, [
    returnedHold!.lent,
  ]);
  await settled();
  returnedHold!.release();
  drafts.save();
  const next = await again(drafts);
  expect(next.shown()).toEqual({ ...SENT, code: null });
});

it("does not bring back an image the person removed after it returned", async () => {
  const { drafts, card } = await written();
  void card.start(never);
  const next = await again(drafts);
  const [first] = next.attachments.held(START).images;
  next.attachments.remove(START, `image-${first!.id}`);
  next.attachments.restore(START, { images: [picture("neww")], files: [] });
  await settled();
  const last = await again(next.drafts);
  expect(last.shown().images).toEqual(["neww", "bbbb"]);
  expect(last.drafts.stored.images.size).toBe(2);
});

it("says that images are gone when the Mac had not stored them yet", async () => {
  const drafts = storedDrafts();
  const slow = { ...drafts, writeImages: () => new Promise<never>(() => undefined) };
  const card = await app(slow);
  card.type(SENT.words);
  card.attachments.restore(START, { images: [picture("aaaa")], files: [NOTES] });
  await settled();
  void card.start(never);
  const next = await again(drafts);
  expect(next.shown()).toEqual({ ...SENT, images: [], notice: "draft_images_lost" });
});
