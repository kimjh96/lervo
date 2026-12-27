import type { ConversationItem } from "@lervo/session-host-contract";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { ConversationItemView } from "../src/features/conversation/view/ConversationItemView/ConversationItemView";
import { StartFailedText } from "../src/features/conversation/view/StartFailedLine/StartFailedLine";
import { everyMessage } from "./every-message";

const haruId = `agt_${"a".repeat(24)}`;

const line = (parameters: Record<string, string | number | boolean>): ConversationItem => ({
  kind: "lervo_notice",
  itemId: "n1",
  createdAtMs: 1,
  state: "complete",
  code: "room_delivery_failed",
  parameters,
});
const inIntl = (element: ReactElement) =>
  renderToStaticMarkup(
    createElement(IntlProvider, { locale: "en", messages: everyMessage }, element),
  );
const render = (item: ConversationItem) => inIntl(createElement(ConversationItemView, { item }));
const words = (parameters: Record<string, string | number | boolean>) =>
  inIntl(createElement(StartFailedText, { parameters, agent: "Haru" }));
const start = { code: "error_during_execution", stage: "start", agentId: haruId };

describe("the line of an agent that fails at start", () => {
  it("names the agent and the provider's reason, then the failures in a row", () => {
    expect(words({ ...start, attempts: 1 })).toBe("Haru could not start (error_during_execution).");
    expect(words({ ...start, attempts: 2 })).toBe(
      "Haru could not start again (error_during_execution, 2 times in a row).",
    );
  });

  it("shows an agent the team does not list by its ID, and any other failed delivery as before", () => {
    expect(render(line({ ...start, attempts: 1 }))).toContain(
      `>${haruId} could not start (error_during_execution).</p>`,
    );
    expect(render(line({ code: "mention_target_inactive" }))).toContain(
      ">Lervo could not deliver a mention (mention_target_inactive).</p>",
    );
  });
});
