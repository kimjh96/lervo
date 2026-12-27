import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import type { BackedWork } from "../src/features/conversation/model/backed-work";
import { WorkCard } from "../src/features/conversation/view/BackedMention/BackedMention";
import { everyMessage } from "./every-message";

const ITEM = "pli_90acbe9c5b3711da56ddc5e4";

const inIntl = (child: ReactNode) =>
  renderToStaticMarkup(
    createElement(IntlProvider, { locale: "en", messages: everyMessage }, child),
  );

const work = (overrides: Partial<BackedWork>): BackedWork => ({
  itemId: ITEM,
  fromAgentId: "agt_eren",
  toAgentId: "agt_orin",
  title: "Popover for a person's work",
  doneWhen: null,
  kind: "new_work",
  commit: null,
  status: "open",
  statusAgentId: "agt_orin",
  statusCommit: null,
  ...overrides,
});

describe("a work card's person party, which the core's work.read answers as null", () => {
  it("names the person who gave the work as you, and says what the work was", () => {
    const card = inIntl(createElement(WorkCard, { work: work({ fromAgentId: null }) }));
    // The giver is the route's first party; the team list here names no agent, so Orin is "An agent".
    expect(card).toMatch(/^<p[^>]*><span[^>]*><span[^>]*>You<\/span>/u);
    expect(card).toContain("New work");
  });

  it("says a question left with the person waits for you", () => {
    const card = inIntl(
      createElement(WorkCard, {
        work: work({ toAgentId: null, kind: "question", status: "waits", statusAgentId: null }),
      }),
    );
    expect(card).toContain("Waits for you");
    expect(card).toContain("Question");
  });
});
