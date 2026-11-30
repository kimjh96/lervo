// The sidebar row's working marks and the header's participant marks come and go with motion
// (ADE motion, "Coming and going" and "Space"; owner, 2026-11-29).
import { readFile } from "node:fs/promises";

import type { AgentSummary } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { MarkStack } from "../src/features/agents/view/MarkStack";
import { ParticipantMarks } from "../src/features/agents/view/ParticipantMarks";
import { WorkingMarks } from "../src/features/agents/view/WorkingMarks";
import type { Workspace } from "../src/features/workspaces/model/types";
import { messagesFor } from "../src/i18n/catalog";

const agent = (agentId: string, displayName: string) =>
  ({ agentId, displayName, mark: null }) as unknown as AgentSummary;
const arin = agent("agt_arin", "Arin");
const ciel = agent("agt_ciel", "Ciel");

const render = (element: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(
    createElement(IntlProvider, { locale: "en", messages: messagesFor("en") }, element),
  );

const row = {
  workspaceId: "wsp_1",
  sessionId: "ses_arin",
  agentId: "agt_arin",
  sessions: [
    { agentId: "agt_arin", sessionId: "ses_arin", access: "write" },
    { agentId: "agt_ciel", sessionId: "ses_ciel", access: "write" },
  ],
} as unknown as Workspace;

describe("motion of the row's and the header's marks", () => {
  it("gives each mark its own place, so one agent can come or go alone", () => {
    const html = render(createElement(MarkStack, { agents: [arin, ciel] }));
    expect(html.match(/<span class="[^"]*mark[^"]*"/gu)?.length).toBeGreaterThanOrEqual(2);
    // The marks the group shows first arrive with it, not one by one.
    expect(html).not.toContain("data-arrived");
    expect(html).not.toContain("data-leaving");
  });

  it("leaves a row without working agents, and a header without known participants, empty", () => {
    // Server rendering reads the stores' initial state: no statuses and no agents. The marks'
    // presence places then hold nothing, so their space is closed until an agent works or joins.
    expect(render(createElement(WorkingMarks, { workspace: row }))).toBe("");
    expect(render(createElement(ParticipantMarks, { participants: ["agt_arin"] }))).toBe("");
  });

  it("gives each mark's place its own share of the overlap, so the ring follows the marks that stay", async () => {
    const css = (
      await readFile(
        new URL("../src/features/agents/view/MarkStack.module.css", import.meta.url),
        "utf8",
      )
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    const rule = (selector: string) =>
      new RegExp(`(?:^|\\})\\s*${selector}\\s*\\{([^}]*)\\}`, "u").exec(css)?.[1] ?? "";
    // Half of the overlap on each side of every place, and the two outer halves back on the group:
    // a place that closes takes its whole share with it, and the group's box, which the working
    // ring is drawn around, ends exactly on the marks that stay.
    expect(rule("\\.mark")).toContain("margin-inline: calc(var(--space-4) / -2);");
    expect(rule("\\.marks")).toContain("padding-inline: calc(var(--space-4) / 2);");
    // No mark's margin depends on the marks beside it: such a margin stayed on a mark while the
    // one before it left, and the ring ended narrower than the mark that stayed.
    for (const [selector, body] of [...css.matchAll(/([^{}]+)\{([^}]*)\}/gu)].map((match) => [
      match[1] ?? "",
      match[2] ?? "",
    ]))
      if (/margin/u.test(body)) expect(selector.trim()).toBe(".mark");
    // A mark keeps its cut while any mark after it stays, so the cut holds through a change in
    // between; only a mark with nothing staying after it is whole.
    expect(css).toContain(".mark:has(~ .mark:not([data-leaving]))");
  });
});
