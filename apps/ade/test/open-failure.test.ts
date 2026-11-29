import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { OpenFailure } from "../src/features/conversation/view/OpenFailure";
import { messagesFor } from "../src/i18n/catalog";

const shown = (code: string, process?: string) =>
  renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", messages: messagesFor("en") },
      createElement(OpenFailure, { code, process }),
    ),
  );

describe("what a conversation that could not open says", () => {
  it("says where a session another session host runs is, and what to do", () => {
    expect(shown("session_held_elsewhere")).toBe(
      "This conversation is already running in another Lervo app or session host. Stop it there, then open it here again (session_held_elsewhere).",
    );
  });

  it("names the process that holds the session when one was found", () => {
    expect(shown("session_held_elsewhere", "60414")).toBe(
      "Process 60414 is running this conversation, in another Lervo app, session host, or terminal. Stop it there, then open it here again (session_held_elsewhere).",
    );
  });

  it("names any other failure by its code", () => {
    expect(shown("session_start_failed")).toBe(
      "The conversation could not open (session_start_failed).",
    );
  });
});
