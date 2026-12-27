// A start that fails while the person looks at another view (Lervo ADE sessions, "Keeping").
import { afterEach, expect, it, vi } from "vitest";

import { useAgentStore } from "../src/features/agents/model";
import { useProjectStore } from "../src/features/projects/model";
import { storedFailures } from "../src/features/start/model/failed-starts";
import {
  FAILED,
  going,
  START_CARD,
  START_INTERRUPTED,
} from "../src/features/start/model/held-start";
import { openFailedStart } from "../src/features/start/model/open-failed-start";
import { useStartStore } from "../src/features/start/model/store";
import { useWorkspaceStore } from "../src/features/workspaces";
import { type Drafts, RequestFailure } from "../src/ports";
import {
  again,
  app,
  awayFrom,
  never,
  NOTES,
  picture,
  reset,
  SENT,
  settled,
  written,
} from "./start-card";
import { storageCutAtEachPlace, storedDrafts } from "./stored-drafts";

afterEach(() => {
  reset();
  useAgentStore.setState(useAgentStore.getInitialState());
  useProjectStore.setState(useProjectStore.getInitialState());
});

const CODE = "application_timeout";
/** What the places of a failure's list and of its cause end with. */
const FAILED_MARK = FAILED.slice(START_CARD.length);
const WHOLE = { ...SENT, code: CODE };
type Card = Awaited<ReturnType<typeof app>>;

/** Ends a start with `CODE` after the person turned to new work. */
async function failAway(card: Card, code = CODE) {
  const refuse = await awayFrom(card);
  await refuse(code);
}

const failures = (drafts: Drafts) => useStartStore.getState().failures ?? storedFailures(drafts);
const named = (drafts: Drafts) =>
  failures(drafts).map(({ failure, draft }) => [failure.code, draft.instruction]);

/** Opens the newest failure and does what the start screen does with what came back. */
async function open(drafts: Drafts, card: Card) {
  const memory = { select: () => undefined } as never;
  openFailedStart({ drafts, memory }, failures(drafts)[0]!.id);
  const { returnedImages, returnedFiles, returnedHold } = useStartStore.getState();
  const back = { images: returnedImages, files: returnedFiles };
  card.attachments.restore(START_CARD, back, [returnedHold!.lent]);
  queueMicrotask(returnedHold!.release);
  useStartStore.setState({ returnedImages: [], returnedFiles: [], returnedHold: null });
  await settled();
}

it("is named with its code, and leaves the card and the view as they are", async () => {
  const { drafts, card } = await written(storedDrafts());
  await failAway(card);
  expect(named(drafts)).toEqual([[CODE, SENT.words]]);
  expect(card.shown()).toMatchObject({ words: "", images: [], files: [], code: null });
  expect(going(drafts)).toEqual([]);
});

it("still returns to the card while the person looks at the start", async () => {
  const { drafts, card } = await written(storedDrafts());
  await card.start(() => Promise.reject(new RequestFailure(CODE)));
  expect(named(drafts)).toEqual([]);
  expect(card.shown()).toMatchObject({ words: SENT.words, code: CODE });
});

it("leaves an agent's profile open, and ends the start behind it", async () => {
  const { drafts, card } = await written(storedDrafts());
  useAgentStore.setState({ profile: "agt_1" });
  await card.start(() => Promise.reject(new RequestFailure(CODE)));
  expect(named(drafts)).toEqual([[CODE, SENT.words]]);
  expect(useStartStore.getState().pending).toBeNull();
  expect(useAgentStore.getState().profile).toBe("agt_1");
});

it("opens in the card whole, and nothing of it stays stored elsewhere", async () => {
  const { drafts, card } = await written(storedDrafts());
  await failAway(card);
  await open(drafts, card);
  expect(card.shown()).toEqual(WHOLE);
  expect(named(drafts)).toEqual([]);
  expect([...drafts.stored.words.keys()].filter((key) => key.includes(FAILED_MARK))).toEqual([]);
  drafts.save();
  expect((await again(drafts)).shown()).toEqual({ ...WHOLE, code: null });
});

it("keeps what the card held after what came back", async () => {
  const { drafts, card } = await written(storedDrafts());
  await failAway(card);
  card.type("Then the header");
  card.attachments.restore(START_CARD, { images: [picture("cccc")], files: [NOTES] });
  await settled();
  await open(drafts, card);
  expect(card.shown()).toEqual({
    ...WHOLE,
    words: "Fix the login\n\nThen the header",
    images: ["aaaa", "bbbb", "cccc"],
  });
});

it("is named with its own code after a restart, and opens whole", async () => {
  const { drafts, card } = await written(storedDrafts());
  await failAway(card);
  const next = await again(drafts);
  expect(named(next.drafts)).toEqual([[CODE, SENT.words]]);
  expect(next.shown()).toMatchObject({ words: "", images: [], files: [], code: null });
  await open(next.drafts, next);
  await settled();
  expect(next.shown()).toEqual(WHOLE);
  expect(next.drafts.stored.images.size).toBe(2);
});

it("names several, newest first, also when a restart is between them", async () => {
  const { drafts, card } = await written(storedDrafts());
  await failAway(card);
  const next = await again(drafts);
  next.type("Then the header");
  await failAway(next, "provider_cli_unavailable");
  const both = [
    ["provider_cli_unavailable", "Then the header"],
    [CODE, SENT.words],
  ];
  expect(named(next.drafts)).toEqual(both);
  const last = await again(next.drafts);
  expect(named(last.drafts)).toEqual(both);
  await open(last.drafts, last);
  expect(named(last.drafts)).toEqual([[CODE, SENT.words]]);
});

it("takes no failure's place in the first start of a next run", async () => {
  const words = new Map<string, string>();
  const images = new Map();
  // Each run reads the modules anew, as an app does, so what a run counts begins again.
  const run = async (instruction: string) => {
    vi.resetModules();
    const card = await import("./start-card");
    const drafts = storedDrafts({ words, images });
    const shown = await card.app(drafts);
    shown.type(instruction);
    await (
      await card.awayFrom(shown)
    )(CODE);
    card.reset();
  };
  await run("Fix the login");
  await run("Then the header");
  const left = storedFailures(storedDrafts({ words, images }));
  expect(left.map(({ draft }) => draft.instruction)).toEqual(["Then the header", "Fix the login"]);
});

it("stays on its way when the storage refuses to name it, and returns to the card", async () => {
  const { drafts, card } = await written(storedDrafts());
  const refuse = await awayFrom(card);
  const save = vi.spyOn(drafts, "save").mockReturnValue(false);
  await refuse(CODE);
  save.mockRestore();
  expect(going(drafts)).toHaveLength(1);
  const next = await again(drafts);
  expect(named(next.drafts)).toEqual([]);
  expect(next.shown()).toEqual({ ...WHOLE, code: START_INTERRUPTED });
});

it("opens whole when its stored cause cannot be read, and says so", async () => {
  const { drafts, card } = await written(storedDrafts());
  await failAway(card);
  const { words } = drafts.stored;
  const cause = [...words.keys()].find((key) => key.endsWith(FAILED_MARK) && key !== FAILED);
  words.set(cause!, "{");
  const next = await again(drafts);
  expect(named(next.drafts)).toEqual([["start_cause_unreadable", SENT.words]]);
  await open(next.drafts, next);
  await settled();
  expect(next.shown()).toEqual({ ...WHOLE, code: "start_cause_unreadable" });
});

it("waits for the card to take the one opened before it", async () => {
  const { drafts, card } = await written(storedDrafts());
  await failAway(card);
  card.type("Then the header");
  await failAway(card);
  const [newest, older] = failures(drafts);
  const memory = { select: () => undefined } as never;
  openFailedStart({ drafts, memory }, newest!.id);
  openFailedStart({ drafts, memory }, older!.id);
  expect(named(drafts)).toEqual([[CODE, SENT.words]]);
  expect(card.shown().words).toBe("Then the header");
});

it("opens in its project with its agents and provider, unless the card holds a draft", async () => {
  const theirs = { participants: ["agt_1", "agt_2"], provider: "codex" };
  const chosen = () => {
    const { participants, provider } = useStartStore.getState().draft;
    return { participants, provider };
  };
  const { drafts, card } = await written(storedDrafts());
  useWorkspaceStore.setState({ repositories: [{ projectId: "/repo" }] as never });
  for (const words of ["", "Then the header"]) {
    useStartStore.setState(({ draft }) => ({ draft: { ...draft, ...theirs, instruction: "Fix" } }));
    await failAway(card);
    const own = { participants: ["agt_3"], provider: "claude" };
    useStartStore.setState(({ draft }) => ({ draft: { ...draft, ...own, instruction: words } }));
    useProjectStore.setState({ selected: "/other" });
    await open(drafts, card);
    expect(useProjectStore.getState().selected).toBe("/repo");
    expect(chosen()).toEqual(words === "" ? theirs : own);
    card.attachments.take(START_CARD);
  }
});

it("leaves the chosen project when its own was removed", async () => {
  const { drafts, card } = await written(storedDrafts());
  await failAway(card);
  useWorkspaceStore.setState({ repositories: [{ projectId: "/other" }] as never });
  useProjectStore.setState({ selected: "/other" });
  await open(drafts, card);
  expect(useProjectStore.getState().selected).toBe("/other");
});

it("leaves a later start on its way", async () => {
  const { card, drafts } = await written(storedDrafts());
  const refuse = await awayFrom(card);
  card.type("Then the header");
  void card.start(never);
  await refuse(CODE);
  expect(useStartStore.getState().pending?.instruction).toBe("Then the header");
  expect(named(drafts)).toEqual([[CODE, SENT.words]]);
});

it("shows the card it opens in", async () => {
  const { drafts, card } = await written(storedDrafts());
  await failAway(card);
  useWorkspaceStore.getState().select("wsp_1");
  await open(drafts, card);
  expect(useWorkspaceStore.getState().selected).toBeNull();
});

it("is found whole wherever the app ends while it is kept or opened", async () => {
  const { drafts, cuts } = storageCutAtEachPlace();
  const { card } = await written(drafts);
  await settled();
  drafts.save();
  const refuse = await awayFrom(card);
  cuts.length = 0;
  await refuse(CODE);
  await open(drafts, card);
  drafts.save();
  expect(cuts.length).toBeGreaterThan(8);
  for (const [at, cut] of cuts.entries()) {
    reset();
    const { drafts: found } = storageCutAtEachPlace(cut);
    const next = await app(found);
    // It is in the card or named for the person to open; an end between the two has it in both.
    if (failures(found).length > 0) await open(found, next);
    await settled();
    const { words, images, files } = next.shown();
    expect(words, `cut ${at}`).toContain(SENT.words);
    expect(new Set(images), `cut ${at}`).toEqual(new Set(SENT.images));
    expect(files, `cut ${at}`).toEqual(SENT.files);
  }
});

it("pushes out no draft and no older failure, however many are left unopened", async () => {
  const replies = Array.from({ length: 20 }, (_, index) => `reply:wsp_${index}`);
  const instructions = Array.from({ length: 25 }, (_, index) => `Work ${index}`);
  const first = storageCutAtEachPlace();
  for (const key of replies) first.drafts.write(key, key);
  const card = await app(first.drafts);
  for (const instruction of instructions) {
    card.type(instruction);
    await failAway(card);
  }
  first.drafts.save();
  const { drafts } = storageCutAtEachPlace(first.cuts.at(-1));
  expect(replies.map((key) => drafts.read(key))).toEqual(replies);
  expect(storedFailures(drafts).map(({ draft }) => draft.instruction)).toEqual(
    [...instructions].reverse(),
  );
});
