// The start card of an app whose start, draft, and attachments are the app's own, over a store that
// is a map a second app starts from.
import { Attachments } from "../src/features/conversation/model/attachments";
import { bindStartDraft } from "../src/features/start/model/draft";
import { START_CARD } from "../src/features/start/model/held-start";
import { startWork } from "../src/features/start/model/start";
import { useStartStore } from "../src/features/start/model/store";
import { bindStart } from "../src/features/start/model/surface";
import { useWorkspaceStore } from "../src/features/workspaces";
import { type AttachedFile, type Drafts, type PreparedImage, RequestFailure } from "../src/ports";
import { storedDrafts } from "./stored-drafts";

export const picture = (data: string): PreparedImage => ({
  mediaType: "image/png",
  data,
  width: 8,
  height: 8,
});
export const NOTES: AttachedFile = {
  path: "/Users/me/notes.md",
  name: "notes.md",
  size: 10,
  directory: false,
  exists: true,
};
export const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

let ends: (() => void)[] = [];
export const reset = () => {
  for (const end of ends) end();
  ends = [];
  for (const store of [useStartStore, useWorkspaceStore])
    store.setState(store.getInitialState() as never);
};

type Saved = ReturnType<typeof storedDrafts>;

/** The start card of an app that starts from what `drafts` holds. */
export async function app(drafts: Drafts) {
  ends.push(bindStartDraft(drafts), bindStart());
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

/** Presses Start, turns to new work, and answers what makes the core refuse the start. */
export async function awayFrom(card: Awaited<ReturnType<typeof app>>) {
  let refuse = (_: Error): void => undefined;
  let done!: Promise<void>;
  // Naming the images takes real time before the core is asked, and only then can it refuse.
  await new Promise<void>((asked) => {
    done = card.start(() => {
      asked();
      return new Promise((_, reject) => (refuse = reject));
    });
  });
  useWorkspaceStore.getState().newWork();
  return (code: string) => {
    refuse(new RequestFailure(code));
    return done;
  };
}

/** Ends the app at once and starts it again from what is stored now. */
export async function again(saved: Saved) {
  const { words, images } = saved.stored;
  const next = storedDrafts({ words: new Map(words), images: new Map(images) });
  await settled(); // What the ended app still had to do reaches neither store of the next one.
  reset();
  return { drafts: next, ...(await app(next)) };
}

export const never = () => new Promise<never>(() => undefined);
export const SENT = {
  words: "Fix the login",
  images: ["aaaa", "bbbb"],
  files: [NOTES.path],
  code: "start_interrupted",
  notice: null,
};

/** An app whose person wrote the instruction with two images and a file, all stored. */
export async function written<Kept extends Drafts>(drafts: Kept) {
  const card = await app(drafts);
  card.type(SENT.words);
  card.attachments.restore(START_CARD, {
    images: [picture("aaaa"), picture("bbbb")],
    files: [NOTES],
  });
  await settled();
  return { drafts, card };
}
