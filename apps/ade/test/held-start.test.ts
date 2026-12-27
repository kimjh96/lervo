// A start the app's end cut off (Lervo ADE sessions, "Keeping"): the start, the card's draft, and
// its attachments are the app's own; the Mac's store is a map a second app starts from.
import { afterEach, describe, expect, it } from "vitest";

import { Attachments } from "../src/features/conversation/model/attachments";
import { bindStartDraft } from "../src/features/start/model/draft";
import { going, placeOf, setGoing, START_CARD } from "../src/features/start/model/held-start";
import { startWork } from "../src/features/start/model/start";
import { useStartStore } from "../src/features/start/model/store";
import { useWorkspaceStore } from "../src/features/workspaces";
import { type AttachedFile, type Drafts, type PreparedImage, RequestFailure } from "../src/ports";
import { storageCutAtEachPlace, type Stored, storedDrafts } from "./stored-drafts";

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
    { key: START_CARD },
  );
  ends.push(attachments.follow(START_CARD));
  await settled();
  const type = (instruction: string) =>
    useStartStore.setState((store) => ({ draft: { ...store.draft, instruction }, error: null }));
  return {
    attachments,
    type,
    /** Presses Start, with a core that does what `answer` does. */
    start: (answer: () => Promise<unknown>) => {
      const taken = attachments.take(START_CARD);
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
      const { images, files } = attachments.held(START_CARD);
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
async function written<Kept extends Drafts>(drafts: Kept) {
  const card = await app(drafts);
  card.type(SENT.words);
  card.attachments.restore(START_CARD, {
    images: [picture("aaaa"), picture("bbbb")],
    files: [NOTES],
  });
  await settled();
  return { drafts, card };
}

it("is back in the card whole, and says that its work may exist", async () => {
  const { drafts, card } = await written(storedDrafts());
  void card.start(never);
  // The app ends in the press itself, before anything else ran.
  const next = await again(drafts);
  expect(next.shown()).toEqual(SENT);
});

it("leaves the card in the press, so a second press finds nothing to start", async () => {
  const { card } = await written(storedDrafts());
  void card.start(never);
  expect(card.shown()).toMatchObject({ words: "", images: [], files: [] });
  expect(useStartStore.getState().pending?.images).toHaveLength(2);
});

it("is back when the app ends later, and still says so after a second end", async () => {
  const { drafts, card } = await written(storedDrafts());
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
  const { drafts, card } = await written(storedDrafts());
  void card.start(never);
  const next = await again(drafts);
  next.type("Fix the login page");
  expect(next.shown().code).toBeNull();
  next.drafts.save();
  const last = await again(next.drafts);
  expect(last.shown()).toEqual({ ...SENT, words: "Fix the login page", code: null });
});

it("comes back with every other start cut off, and what was written since", async () => {
  const { drafts, card } = await written(storedDrafts());
  void card.start(never);
  await settled();
  card.type("Then the header");
  card.attachments.restore(START_CARD, { images: [picture("cccc")], files: [NOTES] });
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
  const { drafts, card } = await written(storedDrafts());
  await card.start(async () => ({ workspaceId: "wsp_1" }));
  await settled();
  expect([...drafts.stored.images.keys()]).toEqual([]);
  expect([...drafts.stored.words.values()]).toEqual([]);
  const next = await again(drafts);
  expect(next.shown()).toEqual({ words: "", images: [], files: [], code: null, notice: null });
});

it("returns from a start that failed once, without that code", async () => {
  const { drafts, card } = await written(storedDrafts());
  await card.start(() => Promise.reject(new RequestFailure("application_timeout")));
  const { returnedImages, returnedFiles, returnedHold, error } = useStartStore.getState();
  expect(error?.code).toBe("application_timeout");
  // What the start screen does with a start that came back.
  card.attachments.restore(START_CARD, { images: returnedImages, files: returnedFiles }, [
    returnedHold!.lent,
  ]);
  await settled();
  returnedHold!.release();
  drafts.save();
  const next = await again(drafts);
  expect(next.shown()).toEqual({ ...SENT, code: null });
});

it("does not bring back an image the person removed after it returned", async () => {
  const { drafts, card } = await written(storedDrafts());
  void card.start(never);
  const next = await again(drafts);
  const [first] = next.attachments.held(START_CARD).images;
  next.attachments.remove(START_CARD, `image-${first!.id}`);
  next.attachments.restore(START_CARD, { images: [picture("neww")], files: [] });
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
  card.attachments.restore(START_CARD, { images: [picture("aaaa")], files: [NOTES] });
  await settled();
  void card.start(never);
  const next = await again(drafts);
  expect(next.shown()).toEqual({ ...SENT, images: [], notice: "draft_images_lost" });
});

describe("an app that ends between two places it writes", () => {
  /** What the card of the app that starts from each of `cuts` shows. */
  const shownAfter = async (cuts: readonly Stored[]) => {
    const all = [];
    for (const cut of cuts) {
      reset();
      const next = await app(storageCutAtEachPlace(cut).drafts);
      await settled();
      all.push(next.shown());
    }
    return all;
  };
  /** The places of the storage after a press whose core never answers, and all that led there. */
  const pressed = async () => {
    const { drafts, cuts } = storageCutAtEachPlace();
    const { card } = await written(drafts);
    await settled();
    drafts.save();
    cuts.length = 0;
    void card.start(never);
    const inPress = [...cuts];
    await settled();
    drafts.save();
    return { inPress, after: cuts.at(-1)! };
  };
  const { code: _code, ...WHOLE } = SENT;

  it("has the whole start once, wherever the press was cut off", async () => {
    const { inPress } = await pressed();
    expect(inPress.length).toBeGreaterThan(4);
    for (const shown of await shownAfter(inPress)) expect(shown).toMatchObject(WHOLE);
  });

  it("has it once, with its code, wherever bringing it back was cut off", async () => {
    const { after } = await pressed();
    reset();
    const { drafts, cuts } = storageCutAtEachPlace(after);
    await app(drafts);
    drafts.save();
    expect(cuts.length).toBeGreaterThan(4);
    for (const shown of await shownAfter(cuts)) expect(shown).toEqual(SENT);
    // No place is left that nothing names.
    const places = [...cuts.at(-1)!.words.keys()].filter((key) => key.includes(placeOf("")));
    expect(places).toEqual([]);
  });

  it("has it in a storage too full to hold it twice", async () => {
    const long = "Fix the login. ".repeat(40).trim();
    const first = storageCutAtEachPlace(undefined, 1000);
    const card = await app(first.drafts);
    card.type(long);
    first.drafts.save();
    void card.start(never);
    first.drafts.save();
    const second = storageCutAtEachPlace(first.cuts.at(-1), 1000);
    for (let start = 0; start < 2; start += 1) {
      reset();
      const next = await app(second.drafts);
      expect(next.shown()).toMatchObject({ words: long, code: "start_interrupted" });
      second.drafts.save();
    }
  });

  it("has it in a storage with little or no room beside the card", async () => {
    const roomy = storageCutAtEachPlace();
    await written(roomy.drafts);
    roomy.drafts.save();
    const from = roomy.cuts.at(-1)!;
    const used = [...from.words].flat().join("").length;
    for (let spare = 0; spare <= 400; spare += 20) {
      reset();
      const { drafts, cuts } = storageCutAtEachPlace(from, used + spare);
      const card = await app(drafts);
      void card.start(never);
      await settled();
      drafts.save();
      const [shown] = await shownAfter([cuts.at(-1)!]);
      const { words, images, files } = WHOLE;
      expect(shown, `${spare} to spare`).toMatchObject({ words, images, files });
    }
  });

  it("still finds a start that the storage did not let into the card", async () => {
    const { drafts, card } = await written(storedDrafts());
    void card.start(never);
    const { words, images } = drafts.stored;
    reset();
    const refusing = { ...storedDrafts({ words: new Map(words), images }), save: () => false };
    await app(refusing);
    // Everything stays where it was, but for the list of starts, which is written by itself.
    const next = storedDrafts({ words: new Map(words), images });
    setGoing(next, going(refusing));
    next.save();
    reset();
    expect((await app(next)).shown()).toMatchObject(WHOLE);
  });

  it("has two starts and what was written since, each once", async () => {
    const { drafts, cuts } = storageCutAtEachPlace();
    const card = await app(drafts);
    for (const words of ["Fix the login", "Fix the logout"]) {
      card.type(words);
      void card.start(never);
      useStartStore.setState({ pending: null });
    }
    card.type("Fix");
    drafts.save();
    const last = cuts.at(-1)!;
    reset();
    const second = storageCutAtEachPlace(last);
    await app(second.drafts);
    second.drafts.save();
    for (const { words } of await shownAfter([last, ...second.cuts]))
      expect(words).toBe("Fix the login\n\nFix the logout\n\nFix");
  });
});
