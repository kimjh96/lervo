// A start nothing answered may have created its work, so no place says that it did not start (Lervo
// ADE design patterns, "Placement").
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { START_CARD, START_INTERRUPTED } from "../src/features/start/model/held-start";
import { openFailedStart } from "../src/features/start/model/open-failed-start";
import type { StartFailure } from "../src/features/start/model/store";
import { useStartStore } from "../src/features/start/model/store";
import { FailedStarts } from "../src/features/start/view/FailedStarts/FailedStarts";
import { JOIN_IMAGES_UNSUPPORTED } from "../src/features/conversation/model";
import { StartAlert } from "../src/features/start/view/StartAlert/StartAlert";
import { sendFailure } from "../src/platform/session-host/requests";
import { type Adapters, AdaptersProvider, type Drafts, RequestFailure } from "../src/ports";
import { everyMessage } from "./every-message";
import { again, app, awayFrom, reset, SENT, settled, written } from "./start-card";
import { storageCutAtEachPlace, storedDrafts } from "./stored-drafts";

afterEach(reset);

function text(element: ReactElement, drafts: Drafts = storedDrafts()): string {
  const adapters = { drafts, projectMemory: { load: () => null, save: () => undefined } };
  const messages = createElement(IntlProvider, { locale: "en", messages: everyMessage }, element);
  const value = adapters as unknown as Adapters;
  return renderToStaticMarkup(createElement(AdaptersProvider, { value }, messages)).replace(
    /<[^>]+>/gu,
    "",
  );
}
const under = (error: StartFailure) =>
  text(createElement(StartAlert, { error, notice: null, className: undefined }));

/** What the start card holds as the failure of a start that ended with `cause`. */
async function failed(cause: unknown): Promise<StartFailure> {
  const { card } = await written(storedDrafts());
  await card.start(() => Promise.reject(cause));
  const { error } = useStartStore.getState();
  reset();
  return error!;
}

it.each([
  "application_timeout",
  "application_unavailable",
  "request_timeout",
  "session_host_unavailable",
])("says under the card that the work may exist when %s ended the start", async (code) => {
  expect(under(await failed(new RequestFailure(code)))).toBe(
    `${code}: Lervo could not confirm the work started, so it may already exist. Look for it in the sidebar before you start it again.`,
  );
});

it.each([
  [
    new RequestFailure("application_unavailable", { reason: "core_start_failed" }),
    "application_unavailable: Lervo could not start the work, because it is not running on this computer.",
  ],
  [
    sendFailure(new Error("session_host_unavailable")),
    "session_host_unavailable: Lervo could not start the work, because it is not connected to this computer.",
  ],
  [
    new RequestFailure("conversation_mode_unsupported"),
    "conversation_mode_unsupported: Lervo could not start the work, because this agent cannot run here yet.",
  ],
  [
    new RequestFailure("provider_cli_unavailable"),
    "provider_cli_unavailable: Lervo could not start the work, because the agent&#x27;s CLI was not found on this computer. Install the CLI, then start the work again.",
  ],
  [
    new RequestFailure(JOIN_IMAGES_UNSUPPORTED),
    "join_images_unsupported: Lervo could not send the images to the agents you mention. Restart Lervo to send them, or start without them.",
  ],
  [
    new RequestFailure("workspace_start_failed", { stage: "worktree" }),
    "workspace_start_failed: Lervo could not create the workspace at the worktree stage.",
  ],
  [
    new RequestFailure("application_failed", { coreCode: "git_failed" }),
    "git_failed: Lervo could not start the work.",
  ],
])("keeps the words of a start that did not happen: %s", async (cause, words) => {
  const failure = await failed(cause);
  await vi.waitFor(() => expect(under(failure)).toBe(words));
});

it("says the code, and that the work may exist, also when the refusals' words cannot load", async () => {
  const refusals = "../src/features/start/view/StartAlert/refusals";
  vi.resetModules();
  const load = vi.fn(() => {
    throw new Error("Failed to fetch dynamically imported module");
  });
  vi.doMock(refusals, load);
  try {
    const fresh = await import("../src/features/start/view/StartAlert/StartAlert");
    await vi.waitFor(() => expect(load).toHaveBeenCalled());
    const shown = (error: StartFailure) =>
      text(createElement(fresh.StartAlert, { error, notice: null, className: undefined }));
    await vi.waitFor(() =>
      expect(shown({ code: "provider_cli_unavailable", stage: null })).toBe(
        "provider_cli_unavailable: Lervo could not start the work.",
      ),
    );
    expect(shown({ code: "request_timeout", stage: null, unconfirmed: true })).toContain(
      "it may already exist",
    );
    expect(shown({ code: START_INTERRUPTED, stage: null })).toContain("the work may already exist");
  } finally {
    vi.doUnmock(refusals);
    vi.resetModules();
  }
});

it("shows a refusal once, with its own words, and nothing in its place before", async () => {
  const refusals = "../src/features/start/view/StartAlert/refusals";
  vi.resetModules();
  const real = await vi.importActual<object>(refusals);
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  vi.doMock(refusals, () => arrived.then(() => real));
  try {
    const fresh = await import("../src/features/start/view/StartAlert/StartAlert");
    const notice = { id: "conversation.draft.notSaved", values: { code: "draft_unkept" } } as const;
    const shown = (error: StartFailure) =>
      text(createElement(fresh.StartAlert, { error, notice, className: undefined }));
    const refused = { code: "provider_cli_unavailable", stage: null };
    expect(shown(refused)).toBe("");
    expect(shown({ code: "request_timeout", stage: null, unconfirmed: true })).toContain(
      "it may already exist",
    );
    arrive();
    await vi.waitFor(() => expect(shown(refused)).toMatch(/^provider_cli_unavailable: /));
    expect(shown(refused)).not.toBe("provider_cli_unavailable: Lervo could not start the work.");
  } finally {
    vi.doUnmock(refusals);
    vi.resetModules();
  }
});

it.each([
  [{ code: "application_timeout", unconfirmed: true }, "confirm the work started"],
  [{ code: "git_failed" }, "start the work"],
])("says the same in the sidebar, with the project when it is another: %o", async (why, words) => {
  for (const [repositoryName, where] of [
    ["", ""],
    ["web", " in web"],
  ]) {
    const drafts = storedDrafts();
    const { keepFailure } = await import("../src/features/start/model/failed-starts");
    const { record, placeOf } = await import("../src/features/start/model/held-start");
    await app(drafts);
    record(drafts, placeOf("1"), "Fix the login", [], []);
    const facts = { repository: "/repo", repositoryName: repositoryName!, provider: "" };
    const lent = { kept: [], stored: Promise.resolve(true), unread: false };
    keepFailure(drafts, "1", { ...facts, failure: { stage: null, ...why } }, { lent, images: [] });
    expect(text(createElement(FailedStarts), drafts)).toBe(
      `${why.code}: Lervo could not ${words}${where}.`,
    );
    reset();
  }
});

describe("a start without an answer, back in the card", () => {
  const code = "application_timeout";
  const silent = () => Promise.reject(new RequestFailure(code));
  const warned = { ...SENT, code };
  const memory = { load: () => null, save: () => undefined };
  /** The card records what came back as its own, as the start screen does. */
  const take = async (card: Awaited<ReturnType<typeof app>>) => {
    const { returnedImages: images, returnedFiles: files, returnedHold } = useStartStore.getState();
    card.attachments.restore(START_CARD, { images, files }, [returnedHold!.lent]);
    queueMicrotask(returnedHold!.release);
    useStartStore.setState({ returnedImages: [], returnedFiles: [], returnedHold: null });
    await settled();
  };

  it("still says after two restarts that the work may exist, with its own code", async () => {
    const { drafts, card } = await written(storedDrafts());
    await card.start(silent);
    await take(card);
    const second = await again(drafts);
    expect(second.shown()).toEqual(warned);
    expect(useStartStore.getState().error?.unconfirmed).toBe(true);
    const third = await again(second.drafts);
    expect(third.shown()).toEqual(warned);
  });

  it("says so after a restart when it was opened from the sidebar", async () => {
    const { drafts, card } = await written(storedDrafts());
    await (
      await awayFrom(card)
    )(code);
    openFailedStart({ drafts, memory }, useStartStore.getState().failures![0]!.id);
    await take(card);
    expect((await again(drafts)).shown()).toEqual(warned);
  });

  it("says nothing more once the person changed the draft", async () => {
    const { drafts, card } = await written(storedDrafts());
    await card.start(silent);
    await take(card);
    const next = await again(drafts);
    // Stored in the change itself, for an app that ends right after it.
    next.type("Fix the login page");
    expect((await again(next.drafts)).shown().code).toBeNull();
  });

  it("keeps no warning for a refusal", async () => {
    const { drafts, card } = await written(storedDrafts());
    await card.start(() => Promise.reject(new RequestFailure("git_failed")));
    await take(card);
    expect((await again(drafts)).shown()).toEqual({ ...SENT, code: null });
  });

  it("is whole and warned about wherever the app ends while it comes back", async () => {
    const { drafts, cuts } = storageCutAtEachPlace();
    const { card } = await written(drafts);
    drafts.save();
    cuts.length = 0;
    await card.start(silent);
    const pressed = cuts.length;
    await take(card);
    drafts.save();
    expect(cuts.length).toBeGreaterThan(pressed);
    for (const cut of cuts.slice(pressed)) {
      reset();
      const shown = (await app(storageCutAtEachPlace(cut).drafts)).shown();
      expect(shown).toMatchObject({ files: SENT.files, images: SENT.images });
      expect([code, "start_interrupted"]).toContain(shown.code);
    }
  });
});
