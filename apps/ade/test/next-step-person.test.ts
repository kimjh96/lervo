import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import type { BackedWork, BackedWorkReader } from "../src/features/conversation/model/backed-work";
import { stepOf } from "../src/features/conversation/model/next-steps";
import { WorkCard } from "../src/features/conversation/view/BackedMention";
import {
  BackedWorkProvider,
  ReadsPeopleProvider,
} from "../src/features/conversation/view/mention-judgment";
import { NextStepsPlace } from "../src/features/conversation/view/NextStepsLine";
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
  title: "Popover for a person's step",
  doneWhen: null,
  kind: "new_work",
  commit: null,
  status: "open",
  statusAgentId: "agt_orin",
  statusCommit: null,
  ...overrides,
});

const read: BackedWorkReader = async () => null;

/** A turn's next-step line, through a core that reads records, and people when `people` says so. */
const line = (value: string, people: boolean) =>
  inIntl(
    createElement(
      BackedWorkProvider,
      { value: read },
      createElement(
        ReadsPeopleProvider,
        { value: people },
        createElement(NextStepsPlace, {
          named: { sender: "agt_eren", steps: [stepOf(value)!], atMs: 9 },
        }),
      ),
    ),
  );

describe('a next step a person gave or holds (ADE rooms, "Next steps")', () => {
  it("opens its work once the core reads people, and stays words before", () => {
    const given = `${ITEM} - agt_eren Read the person's step`;
    expect(line(given, true)).toContain('role="button"');
    expect(line(given, false)).not.toContain('role="button"');
    // A value from a core before the title names no one: it stays words either way.
    expect(line(ITEM, true)).not.toContain('role="button"');
  });

  it("names the person as you in the line", () => {
    expect(line(`${ITEM} agt_eren - Choose the pill color`, true)).toContain(
      "You · Choose the pill color",
    );
  });

  it("never names Lervo as you: its records stay words, with Lervo named when it holds one", () => {
    // Lervo asked Eren for work (lervoAsks), and Eren, whose turn it is, holds it.
    const held = line(`${ITEM} lervo agt_eren Grow the memory`, true);
    expect(held).not.toContain('role="button"');
    expect(held).not.toContain("You");
    expect(held).toContain(">Grow the memory<");
    // Eren gave the result, and the record is back with Lervo.
    const back = line(`${ITEM} lervo lervo Grow the memory`, true);
    expect(back).not.toContain('role="button"');
    expect(back).not.toContain("You");
    expect(back).toContain("Lervo · Grow the memory");
  });

  it("names no one as you from a core that does not read people, whose `-` may be Lervo", () => {
    const old = line(`${ITEM} agt_eren - Grow the memory`, false);
    expect(old).not.toContain("You");
    expect(old).toContain(">Grow the memory<");
  });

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
