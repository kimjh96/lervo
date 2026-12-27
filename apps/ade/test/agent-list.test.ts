import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import type { LineAgent } from "../src/features/conversation/model/working-line";
import { AgentList } from "../src/features/conversation/view/AgentList/AgentList";
import { everyMessage } from "./every-message";

const agent = (name: string, activity: string, needsYou = false): LineAgent => ({
  agentId: `agt_${name}`,
  name,
  lead: name === "Yuna",
  needsYou,
  retrying: false,
  activity,
  startedAtMs: null,
});

describe("the opened list of agents at work (pli_303c6d24)", () => {
  const html = renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage },
      createElement(AgentList, {
        agents: [agent("Yuna", "Waiting"), agent("Haru", "Needs you", true)],
      }),
    ),
  );
  const text = html.replace(/<[^>]+>/gu, "");

  it("shows only the rows, with no count above them", () => {
    // The old heading counted a Waiting agent as working: "1 working · 1 needs you".
    expect(text).not.toMatch(/working|needs you ·/iu);
    expect(text).toContain("YunaWaiting");
    expect(text).toContain("HaruNeeds you");
  });

  it("is a region named for a screen reader", () => {
    expect(html).toMatch(/^<div class="[^"]*" role="region" aria-label="Agents at work">/u);
  });
});
