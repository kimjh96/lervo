// A start nothing answered may have created its work, so no place says that it did not start (Lervo
// ADE design patterns, "Placement").
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it } from "vitest";

import { START_CARD } from "../src/features/start/model/held-start";
import { openFailedStart } from "../src/features/start/model/open-failed-start";
import type { StartFailure } from "../src/features/start/model/store";
import { useStartStore } from "../src/features/start/model/store";
import { FailedStarts } from "../src/features/start/view/FailedStarts/FailedStarts";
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
  [new RequestFailure("application_unavailable", { reason: "core_start_failed" }), "reachable"],
  [sendFailure(new Error("session_host_unavailable")), "connected"],
  [new RequestFailure("provider_cli_unavailable"), "CLI was not found"],
  [
    new RequestFailure("application_failed", { coreCode: "git_failed" }),
    "Lervo could not start the work (git_failed).",
  ],
])("keeps the words of a start that did not happen: %s", async (cause, words) => {
  const failure = await failed(cause);
  expect(under(failure)).toContain(words);
  expect(under(failure)).not.toContain("may already exist");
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
