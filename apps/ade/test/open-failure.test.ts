import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import type { OpenStep } from "../src/features/conversation/model/open-failure";
import { OpenFailure } from "../src/features/conversation/view/OpenFailure/OpenFailure";
import { everyMessage } from "./every-message";

const shown = (code: string, process: string | null = null, step: OpenStep = "open") =>
  renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage },
      createElement(OpenFailure, { failure: { code, process, step } }),
    ),
  );

describe("what a conversation that could not open says", () => {
  it("says where a session another session host runs is, and what to do", () => {
    expect(shown("session_held_elsewhere")).toBe(
      "Lervo could not open this conversation (session_held_elsewhere). Another Lervo app or session host runs it. Stop it there, then open it here again.",
    );
  });

  it("names the process that holds the session when one was found", () => {
    expect(shown("session_held_elsewhere", "60414")).toBe(
      "Lervo could not open this conversation (session_held_elsewhere). Process 60414 runs it, in another Lervo app, session host, or terminal. Stop it there, then open it here again.",
    );
  });

  it("names any other failure by its code", () => {
    expect(shown("session_start_failed")).toBe(
      "Lervo could not open this conversation (session_start_failed).",
    );
  });

  it("says a reconnect over a conversation already shown may miss newer messages", () => {
    expect(shown("request_timeout", null, "reconnect")).toBe(
      "Lervo could not reconnect this conversation (request_timeout). Messages since it was last connected may not show.",
    );
    expect(shown("session_held_elsewhere", "60414", "reconnect")).toBe(
      "Lervo could not reconnect this conversation (session_held_elsewhere). Process 60414 runs it, in another Lervo app, session host, or terminal. Stop it there, then open it here again.",
    );
  });
  it("says a resume that failed shows only what the stopped session saved", () => {
    expect(shown("provider_cli_unavailable", null, "resume")).toBe(
      "Lervo could not resume this conversation (provider_cli_unavailable). It shows the messages saved before it stopped.",
    );
    expect(shown("session_held_elsewhere", null, "resume")).toBe(
      "Lervo could not resume this conversation (session_held_elsewhere). Another Lervo app or session host runs it. Stop it there, then open it here again.",
    );
  });
});
