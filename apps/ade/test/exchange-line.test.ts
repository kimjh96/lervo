import type { ConversationItem } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createIntl, IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { ConversationItemView } from "../src/features/conversation/view/renderers";
import { everyMessage } from "./every-message";

const line = (
  code: string,
  parameters: Record<string, string | number | boolean>,
): ConversationItem => ({
  kind: "lervo_notice",
  itemId: "n1",
  createdAtMs: 1,
  state: "complete",
  code,
  parameters,
});
/** The line's words, as a quiet room line shows them. */
const words = (code: string, parameters: Record<string, string | number | boolean>) => {
  const html = renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage, onError: (error) => expect.fail(String(error)) },
      createElement(ConversationItemView, { item: line(code, parameters) }),
    ),
  );
  expect(html).toMatch(/^<p class="[^"]*roomLine[^"]*">/u);
  return html.replace(/<[^>]+>/gu, "");
};
const loop = { turns: 6, limit: 6, agents: "Arin, Ciel", waiting: 3, decider: "Yuna" };

describe("the room lines of the agents' exchange", () => {
  it("names a stopped loop, the messages it holds, and who decides", () => {
    expect(words("room_paused", { ...loop, reason: "loop" })).toBe(
      "Loop stopped: Arin, Ciel went 6 turns without progress · 3 messages waiting · Yuna decides",
    );
    expect(words("room_paused", { ...loop, limit: 24, reason: "depth", waiting: 1 })).toBe(
      "Loop stopped: Arin, Ciel reached a chain of 24 turns · 1 message waiting · Yuna decides",
    );
  });

  it("says when waiting messages could not be saved", () => {
    expect(words("room_exchange_unsaved", { waiting: 1 })).toBe(
      "Saving failed · 1 waiting message may be lost if Lervo stops before the next save",
    );
    expect(words("room_exchange_unsaved", { waiting: 3 })).toBe(
      "Saving failed · 3 waiting messages may be lost if Lervo stops before the next save",
    );
  });

  it("reads a core's line from before loops as agents that stopped, without the budget", () => {
    expect(words("room_paused", { turns: 48, limit: 48 })).toBe(
      "Agents stopped after 48 turns · Reply to start again",
    );
  });

  it("says why messages are held and when they go out", () => {
    const held = { agent: "Arin" };
    expect(words("room_exchange_held", { ...held, waiting: 1, reason: "window" })).toBe(
      "1 message waiting · held at the exchange budget, sent when it frees up",
    );
    expect(words("room_exchange_held", { ...held, waiting: 4, reason: "loop" })).toBe(
      "4 messages waiting · held until the loop resumes",
    );
    expect(words("room_exchange_held", { ...held, waiting: 2, reason: "depth" })).toBe(
      "2 messages waiting · held until the loop resumes",
    );
    expect(words("room_exchange_held", { ...held, waiting: 2 })).toBe("2 messages waiting");
  });

  it("names who resumed the exchange and the messages it released", () => {
    expect(words("room_exchange_resumed", { by: "Yuna", released: 3 })).toBe(
      "Yuna resumed the exchange · 3 messages released",
    );
    expect(words("room_exchange_resumed", { by: "Owner", released: 1 })).toBe(
      "Owner resumed the exchange · 1 message released",
    );
    expect(words("room_exchange_resumed", { by: "Owner", released: 0 })).toBe(
      "Owner resumed the exchange",
    );
  });
});

describe("the working line of a stopped loop", () => {
  const intl = createIntl({ locale: "en", messages: everyMessage });

  it("names who decides, and reads a core's line from before loops without the budget", () => {
    expect(intl.formatMessage({ id: "conversation.pausedLoop" }, { decider: "Yuna" })).toBe(
      "Agents stopped in a loop · Yuna decides, or reply to resume",
    );
    expect(intl.formatMessage({ id: "conversation.paused" })).toBe(
      "Agents stopped · Reply to start again",
    );
  });
});
