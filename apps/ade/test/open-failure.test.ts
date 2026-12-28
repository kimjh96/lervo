import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { openFailed, type OpenStep } from "../src/features/conversation/model/open-failure";
import { OpenFailure } from "../src/features/conversation/view/OpenFailure/OpenFailure";
import { RequestFailure } from "../src/ports";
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
      "session_held_elsewhere: Lervo could not open this conversation. Another Lervo app or session host runs it. Stop it there, then open it here again.",
    );
  });

  it("names the process that holds the session when one was found", () => {
    expect(shown("session_held_elsewhere", "60414")).toBe(
      "session_held_elsewhere: Lervo could not open this conversation. Process 60414 runs it, in another Lervo app, session host, or terminal. Stop it there, then open it here again.",
    );
  });

  it("names any other failure by its code", () => {
    expect(shown("session_start_failed")).toBe(
      "session_start_failed: Lervo could not open this conversation.",
    );
  });

  it("says a reconnect over a conversation already shown may miss newer messages", () => {
    expect(shown("request_timeout", null, "reconnect")).toBe(
      "request_timeout: Lervo could not reconnect this conversation. Messages since it was last connected may not show.",
    );
    expect(shown("session_held_elsewhere", "60414", "reconnect")).toBe(
      "session_held_elsewhere: Lervo could not reconnect this conversation. Process 60414 runs it, in another Lervo app, session host, or terminal. Stop it there, then open it here again.",
    );
  });
  it("says a resume that failed shows only what the stopped session saved", () => {
    expect(shown("provider_cli_unavailable", null, "resume")).toBe(
      "provider_cli_unavailable: Lervo could not resume this conversation. It shows the messages saved before it stopped.",
    );
    expect(shown("session_held_elsewhere", null, "resume")).toBe(
      "session_held_elsewhere: Lervo could not resume this conversation. Another Lervo app or session host runs it. Stop it there, then open it here again.",
    );
  });
});

describe("the code an open that failed shows", () => {
  it("is the core's own when the core refused, else the protocol's", () => {
    const refused = new RequestFailure("application_failed", {
      coreCode: "hosted_launches_unreadable",
    });
    expect(openFailed(refused, "open").code).toBe("hosted_launches_unreadable");
    expect(openFailed(new RequestFailure("request_timeout"), "open").code).toBe("request_timeout");
  });

  it("is the holder's for a session that another session host runs", () => {
    const held = new RequestFailure("session_start_failed", {
      reason: "session_held_elsewhere",
      process: "60414",
    });
    expect(openFailed(held, "resume")).toEqual({
      code: "session_held_elsewhere",
      process: "60414",
      step: "resume",
    });
  });
});
