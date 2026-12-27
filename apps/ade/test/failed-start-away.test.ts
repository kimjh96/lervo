// A start that fails while the person looks at another view (Lervo ADE sessions, "Keeping").
import { afterEach, expect, it } from "vitest";

import { useAgentStore } from "../src/features/agents/model";
import { storedFailures } from "../src/features/start/model/failed-starts";
import { FAILED, going, START_CARD } from "../src/features/start/model/held-start";
import { openFailedStart } from "../src/features/start/model/open-failed-start";
import { useStartStore } from "../src/features/start/model/store";
import { useWorkspaceStore } from "../src/features/workspaces";
import { type Drafts, RequestFailure } from "../src/ports";
import { again, app, NOTES, picture, reset, SENT, settled, written } from "./start-card";
import { storageCutAtEachPlace, storedDrafts } from "./stored-drafts";

afterEach(() => {
  reset();
  useAgentStore.setState(useAgentStore.getInitialState());
});

const CODE = "application_timeout";
const WHOLE = { ...SENT, code: CODE };
type Card = Awaited<ReturnType<typeof app>>;

/** Presses Start, turns to new work, and answers what makes the core refuse the start. */
async function awayFrom(card: Card) {
  let refuse = (_: Error): void => undefined;
  const done = card.start(() => new Promise((_, reject) => (refuse = reject)));
  await settled();
  useWorkspaceStore.getState().newWork();
  return (code = CODE) => {
    refuse(new RequestFailure(code));
    return done;
  };
}

const failures = (drafts: Drafts) => useStartStore.getState().failures ?? storedFailures(drafts);
const named = (drafts: Drafts) =>
  failures(drafts).map(({ failure, draft }) => [failure.code, draft.instruction]);

/** Opens the newest failure and does what the start screen does with what came back. */
async function open(drafts: Drafts, card: Card) {
  const memory = { load: () => null, save: () => undefined } as never;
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
  await (
    await awayFrom(card)
  )();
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
  await (
    await awayFrom(card)
  )();
  await open(drafts, card);
  expect(card.shown()).toEqual(WHOLE);
  expect(named(drafts)).toEqual([]);
  expect(drafts.stored.words.get(FAILED)).toBeUndefined();
  drafts.save();
  expect((await again(drafts)).shown()).toEqual({ ...WHOLE, code: null });
});

it("keeps what the card held after what came back", async () => {
  const { drafts, card } = await written(storedDrafts());
  await (
    await awayFrom(card)
  )();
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
  await (
    await awayFrom(card)
  )();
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
  await (
    await awayFrom(card)
  )();
  const next = await again(drafts);
  next.type("Then the header");
  await (
    await awayFrom(next)
  )("provider_cli_unavailable");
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

it("is found whole wherever the app ends while it is kept or opened", async () => {
  const { drafts, cuts } = storageCutAtEachPlace();
  const { card } = await written(drafts);
  await settled();
  drafts.save();
  const refuse = await awayFrom(card);
  cuts.length = 0;
  await refuse();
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
