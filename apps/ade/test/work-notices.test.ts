import type { ConversationItem } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { ConversationItemView } from "../src/features/conversation/view/ConversationItemView/ConversationItemView";
import { ToolLinesProvider } from "../src/features/conversation/view/ToolLinesProvider/ToolLinesProvider";
import { everyMessage } from "./every-message";

/** The notices about stops, waiting messages, and work, by the code the core or the host sends. */
const CODES = [
  "message_not_given",
  "stop_unkept",
  "stop_unsaved",
  "stopped_with_work",
  "stopped_work_left",
  "turns_waiting",
  "work_call_unrecorded",
  "work_inactive",
  "work_message_unrecorded",
  "work_message_unsure",
  "work_turn_unrecorded",
  "owner_words_unsaved",
  "work_stop_unsaved",
];

const render = (code: string) => {
  const item: ConversationItem = {
    kind: "lervo_notice",
    itemId: "n1",
    createdAtMs: 1,
    state: "complete",
    code,
    parameters: {},
  };
  return renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage },
      createElement(
        ToolLinesProvider,
        { conversation: {} },
        createElement(ConversationItemView, { item }),
      ),
    ),
  );
};

describe("the notices about stops, waiting messages, and work", () => {
  it.each(CODES)("says what %s means, never its name", (code) => {
    const shown = render(code);
    expect(shown).not.toContain(code);
    expect(shown).not.toContain("cannot show this notice");
    expect(shown).toMatch(/(?:agent|Agents|Lervo could not)/u);
  });
});
