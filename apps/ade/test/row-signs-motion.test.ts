// The sidebar row's working marks and the header's participant marks come and go with motion
// (ADE motion, "Coming and going" and "Space"; owner, 2026-11-29).
import { readFile } from "node:fs/promises";

import type { AgentSummary } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { MarkStack } from "../src/features/agents/view/MarkStack/MarkStack";
import { ParticipantMarks } from "../src/features/agents/view/ParticipantMarks/ParticipantMarks";
import { WorkingMarks } from "../src/features/agents/view/WorkingMarks/WorkingMarks";
import type { Workspace } from "../src/features/workspaces/model/types";
import { everyMessage } from "./every-message";

const agent = (agentId: string, displayName: string) =>
  ({ agentId, displayName, mark: null }) as unknown as AgentSummary;
const arin = agent("agt_arin", "Arin");
const ciel = agent("agt_ciel", "Ciel");

const render = (element: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(
    createElement(IntlProvider, { locale: "en", messages: everyMessage }, element),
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
    expect(html).not.toContain("data-leaving");
  });

  it("leaves a row without working agents, and a header without known participants, empty", () => {
    // Server rendering reads the stores' initial state: no statuses and no agents. The marks'
    // presence places then hold nothing, so their space is closed until an agent works or joins.
    expect(render(createElement(WorkingMarks, { workspace: row }))).toBe("");
    expect(render(createElement(ParticipantMarks, { participants: ["agt_arin"] }))).toBe("");
  });

  it("gives each mark's place its own share of the overlap, so the ring follows the marks that stay", async () => {
    const sheet = async (name: string) =>
      (
        await readFile(
          new URL(`../src/features/agents/view/${name}/${name}.module.css`, import.meta.url),
          "utf8",
        )
      ).replace(/\/\*[\s\S]*?\*\//gu, "");
    const css = `${await sheet("MarkStack")}\n${await sheet("StackedMark")}`;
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
    // between; only a mark with nothing staying after it is whole. The group marks each cut mark,
    // and moves the cut itself on its place's clock (pli_15a486e7).
    expect(rule("\\.mark\\[data-cut\\]")).toContain("--mark-cut:");
    const stack = await readFile(
      new URL("../src/features/agents/view/MarkStack/MarkStack.tsx", import.meta.url),
      "utf8",
    );
    expect(stack).toContain("cut={shown.slice(index + 1).some((later) => !later.leaving)}");
  });

  it("moves the cut by the mask's stops, so a whole mark's mask still has a circle (pli_f78f7541)", async () => {
    const css = (
      await readFile(
        new URL("../src/features/agents/view/StackedMark/StackedMark.module.css", import.meta.url),
        "utf8",
      )
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    const mask = /mask-image:\s*radial-gradient\(([^;]*)\);/u.exec(css)?.[1] ?? "";
    const [shape = "", ...stops] = mask.split(/,(?![^(]*\))/u).map((part) => part.trim());
    // The app's WebKit paints a radial gradient whose circle has no size as transparent: a whole
    // mark, whose cut is 0, took its circle's size from the cut, and the last place of every group
    // painted nothing. The circle keeps the default size; the cut is where its stops are.
    expect(shape).toMatch(/^circle at /u);
    expect(shape).not.toContain("--mark-cut");
    // Two stops at one length are a hard edge, which the app's WebKit painted as stair steps
    // around the next mark (pli_b74b87eb): the mark turns opaque over a pixel past the cut.
    expect(stops).toEqual([
      "transparent var(--mark-cut)",
      "currentcolor calc(var(--mark-cut) + 1px)",
    ]);
  });

  it("gives a folded parent's row its own work and the work its fold hides (owner, 2026-12-02)", async () => {
    // Server rendering reads only the stores' initial state, so the wiring is checked here and the
    // agents a row shows are checked through `rowWorkingAgents` in the agents tests.
    const read = (path: string) => readFile(new URL(path, import.meta.url), "utf8");
    const list = await read("../src/features/workspaces/view/WorkspaceRow/WorkspaceRow.tsx");
    // The signs render folded or not, with the sub-conversations the fold hides.
    expect(list).toContain("props.signs?.(workspace, folded ? props.subs : [])");
    expect(list).not.toContain("folded ? null : props.signs");
    const frame = await read("../src/app/Frame/Frame.tsx");
    expect(frame).toContain("<WorkingMarks workspace={workspace} folded={folded} />");
    const marks = await read("../src/features/agents/view/WorkingMarks/WorkingMarks.tsx");
    expect(marks).toContain(
      "rowWorkingAgents(props.workspace, props.folded ?? [], store.statuses)",
    );
    // With no statuses, a folded row still shows nothing.
    expect(render(createElement(WorkingMarks, { workspace: row, folded: [row] }))).toBe("");
  });

  it("keeps every conversation row one height, working or not, top-level or under a parent", async () => {
    const source = await readFile(
      new URL("../src/features/workspaces/view/WorkspaceRow/WorkspaceRow.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain("props.signs");
    // The marks keep their own place directly in the signs' flex group: wrapped in another place's
    // block layer they sat on a line box, which WebKit made 19.2 px against the label's 18.9 px.
    expect(source).not.toMatch(/<Presence[^>]*>\s*\{[^}]*props\.signs/u);
    const css = (
      await readFile(
        new URL(
          "../src/features/workspaces/view/WorkspaceList/WorkspaceList.module.css",
          import.meta.url,
        ),
        "utf8",
      )
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    // A sub-conversation's smaller type keeps the list's line, so its row is as tall as any other.
    const sub = /li\[data-depth="1"\] button\s*\{([^}]*)\}/u.exec(css)?.[1] ?? "";
    expect(sub).toContain(
      "line-height: calc(var(--type-list-size) * var(--type-list-line-height));",
    );
  });
});
