// A turn the core starts in a sub-conversation shows in the sidebar: on the sub-conversation's own
// row, on a nested one's, and on a folded parent's row however many agents work under it (owner,
// 2026-12-06: turns spent tokens with no mark anywhere).
import type { AgentSummary } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { rowMarks, rowWorkingAgents } from "../src/features/agents/model/decisions";
import { MarkStack } from "../src/features/agents/view/MarkStack";
import { nestedRows } from "../src/features/workspaces/model/nesting";
import type { Workspace } from "../src/features/workspaces/model/types";
import { everyMessage } from "./every-message";

type Statuses = Parameters<typeof rowWorkingAgents>[2];

const agent = (name: string) =>
  ({ agentId: `agt_${name}`, displayName: name, mark: null }) as unknown as AgentSummary;
const team = ["Yuna", "Sena", "Haru", "Eren", "Noel", "Orin"].map(agent);

/** A conversation as the core lists it: its lead's session first, then each member's. */
const conversation = (
  workspaceId: string,
  sessions: readonly (readonly [name: string, sessionId: string])[],
  above: readonly string[] = [],
) =>
  ({
    workspaceId,
    agentId: `agt_${sessions[0]![0]}`,
    sessionId: sessions[0]![1],
    sessions: sessions.map(([name, sessionId]) => ({
      agentId: `agt_${name}`,
      sessionId,
      access: "write",
    })),
    ...(above.length === 0 ? {} : { parentWorkspaceId: above[0], ancestorWorkspaceIds: above }),
  }) as unknown as Workspace;

// The team room and its sub-conversations at 09:10Z on 2026-12-06, as the core listed them; the
// session IDs stand for those the session host ran.
const room = conversation("wsp_room", [
  ["Yuna", "s-room-yuna"],
  ["Sena", "s-room-sena"],
  ["Orin", "s-room-orin"],
]);
const release = conversation(
  "wsp_release",
  [
    ["Haru", "s-release-haru"],
    ["Yuna", "s-release-yuna"],
    ["Eren", "s-release-eren"],
  ],
  ["wsp_room"],
);
const rules = conversation("wsp_rules", [["Noel", "s-rules-noel"]], ["wsp_room"]);
// Started from `rules`, so it nests a level deeper than the sidebar shows.
const judge = conversation("wsp_judge", [["Noel", "s-judge-noel"]], ["wsp_rules", "wsp_room"]);
const listed = [room, release, rules, judge];

const statuses = {
  "s-room-yuna": "working",
  "s-room-sena": "working",
  "s-room-orin": "idle",
  "s-release-haru": "working",
  "s-release-yuna": "working",
  "s-release-eren": "working",
  "s-rules-noel": "idle",
  // The session the core started for the delivered turn; the list names it as the member's.
  "s-judge-noel": "starting",
} as unknown as Statuses;

/** The agents each row shows working, with the fold as given. */
function shownWork(folded: ReadonlySet<string>) {
  return nestedRows(listed, folded).map((row) => [
    row.workspace.workspaceId,
    rowWorkingAgents(
      row.workspace,
      folded.has(row.workspace.workspaceId) ? row.children : [],
      statuses,
    ),
  ]);
}

describe("work the core starts in sub-conversations (owner, 2026-12-06)", () => {
  it("shows a turn in a sub-conversation, and in one nested under it, on its own row", () => {
    expect(shownWork(new Set())).toEqual([
      ["wsp_room", ["agt_Yuna", "agt_Sena"]],
      ["wsp_release", ["agt_Haru", "agt_Yuna", "agt_Eren"]],
      ["wsp_rules", []],
      ["wsp_judge", ["agt_Noel"]],
    ]);
  });

  it("keeps every agent working under a folded parent on its row, nested ones included", () => {
    expect(shownWork(new Set(["wsp_room"]))).toEqual([
      ["wsp_room", ["agt_Yuna", "agt_Sena", "agt_Haru", "agt_Eren", "agt_Noel"]],
    ]);
  });

  it("counts the agents past the third mark, so none of them goes unseen", () => {
    const [[, working]] = shownWork(new Set(["wsp_room"])) as [[string, string[]]];
    const marks = rowMarks(working, [], team);
    // The three marks were all the group showed: Eren and Noel worked with no mark anywhere.
    expect(marks.shown.map((shown) => shown.displayName)).toEqual(["Yuna", "Sena", "Haru"]);
    expect(marks.more).toBe(2);
    expect(marks.named.map((named) => named.displayName)).toEqual([
      "Yuna",
      "Sena",
      "Haru",
      "Eren",
      "Noel",
    ]);
    expect(marks.turns).toBe(true);
  });

  it("counts background work after the working agents, and needs no count for three", () => {
    const marks = rowMarks(["agt_Yuna"], ["agt_Haru", "agt_Orin"], team);
    expect(marks).toMatchObject({ more: 0, turns: true });
    expect(marks.shown.map((shown) => shown.displayName)).toEqual(["Yuna", "Haru", "Orin"]);
    const left = rowMarks([], ["agt_Haru", "agt_Orin", "agt_Sena", "agt_Noel"], team);
    expect(left).toMatchObject({ more: 1, turns: false });
    // An agent the shown project does not name, such as one of Lervo's, is neither shown nor counted.
    expect(rowMarks(["agt_lervo"], [], team)).toMatchObject({ shown: [], more: 0, named: [] });
  });

  it("draws the count as the group's last place, after the marks", () => {
    const html = renderToStaticMarkup(
      createElement(
        IntlProvider,
        { locale: "en", messages: everyMessage },
        createElement(MarkStack, { agents: team.slice(0, 3), more: 2 }),
      ),
    );
    // Three marks, then the count as plain figures in a place of its own, not another mark, so
    // the last mark stays whole (Mira, 2026-12-06).
    const group = /class="_marks_([a-z0-9]+)"/u.exec(html)?.[1];
    expect(group).toBeDefined();
    expect(html.split(`<span class="_mark_${group}"`)).toHaveLength(4);
    expect(html).toMatch(
      new RegExp(`<span class="_count_${group}" aria-hidden="true">.*\\+2(</span>)+$`, "u"),
    );
    expect(
      renderToStaticMarkup(
        createElement(
          IntlProvider,
          { locale: "en", messages: everyMessage },
          createElement(MarkStack, { agents: team.slice(0, 3) }),
        ),
      ),
    ).not.toContain("+");
  });
});
