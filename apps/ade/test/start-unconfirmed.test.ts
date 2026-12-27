// A start nothing answered may have created its work, so no place says that it did not start (Lervo
// ADE design patterns, "Placement").
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { afterEach, expect, it } from "vitest";

import type { StartFailure } from "../src/features/start/model/store";
import { useStartStore } from "../src/features/start/model/store";
import { FailedStarts } from "../src/features/start/view/FailedStarts/FailedStarts";
import { StartAlert } from "../src/features/start/view/StartAlert/StartAlert";
import { sendFailure } from "../src/platform/session-host/requests";
import { type Adapters, AdaptersProvider, type Drafts, RequestFailure } from "../src/ports";
import { everyMessage } from "./every-message";
import { app, reset, written } from "./start-card";
import { storedDrafts } from "./stored-drafts";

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
    `Lervo could not confirm the work started, so it may already exist. Look for it in the sidebar before you start it again (${code}).`,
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
      `Lervo could not ${words}${where} (${why.code}).`,
    );
    reset();
  }
});
