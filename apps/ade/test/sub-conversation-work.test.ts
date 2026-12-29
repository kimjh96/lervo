// A turn the core starts in a sub-conversation shows in the sidebar: on the sub-conversation's own
// row, on a nested one's, and on a folded parent's row (owner, 2026-12-02). Folding a room only
// folds it: its row shows at most three marks and nothing after them (owner, 2026-12-06).
import type { AgentSummary } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it, vi } from "vitest";

import { rowMarks, rowWorkingAgents } from "../src/features/agents/model/decisions";
import { MarkStack } from "../src/features/agents/view/MarkStack/MarkStack";
import { WorkingMarks } from "../src/features/agents/view/WorkingMarks/WorkingMarks";
import { nestedRows } from "../src/features/workspaces/model/nesting";
import type { Workspace } from "../src/features/workspaces/model/types";
import { everyMessage } from "./every-message";

type Statuses = Parameters<typeof rowWorkingAgents>[2]["statuses"];

// Server rendering reads a store's initial state, so the row's stores answer with this state.
const stores = vi.hoisted(() => ({ workspace: {} as object, agent: {} as object }));
vi.mock("../src/features/workspaces", async (original) => ({
  ...(await original<object>()),
  useWorkspaceStore: (select: (state: object) => unknown) => select(stores.workspace),
}));
vi.mock("../src/features/agents/model/store", async (original) => ({
  ...(await original<object>()),
  useAgentStore: (select: (state: object) => unknown) => select(stores.agent),
}));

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
    rowWorkingAgents(row.workspace, folded.has(row.workspace.workspaceId) ? row.children : [], {
      statuses,
      backgrounds: {},
    }),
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

  it("draws a folded room with five agents working as two marks and a count, naming all five", () => {
    stores.workspace = { statuses, backgrounds: {} };
    stores.agent = { agents: team };
    const html = renderToStaticMarkup(
      createElement(
        IntlProvider,
        { locale: "en", messages: everyMessage },
        createElement(WorkingMarks, { workspace: room, folded: [release, rules, judge] }),
      ),
    );
    // The fold hands the row five working agents. The group keeps three places (mockup
    // ade-dot-and-overflow, option C): two marks, and "+3" for Haru, Eren, and Noel in the third.
    const letters = [...html.matchAll(/class="_letter_[a-z0-9]+"[^>]*>([^<]*)</gu)].map(
      (letter) => letter[1],
    );
    expect(letters).toEqual(["Y", "S"]);
    expect(html.replace(/<[^>]*>/gu, "")).toBe("YS+3");
    expect(html).toContain('aria-label="Yuna, Sena, Haru, Eren, Noel are working"');
  });

  it("spells counts out to nine and reads larger ones as 9+, so the count fits its mark", () => {
    // "+12" in the count's type is as wide as a mark's circle, which cut its sign and its last
    // figure (Mira, pli_115e64f3). Twelve agents leave the third place ten to count.
    const crowd = Array.from({ length: 12 }, (_, index) => agent(`A${index}`));
    const textOf = (size: number) => {
      const marks = rowMarks(
        crowd.slice(0, size).map((member) => member.agentId),
        crowd,
      );
      const html = renderToStaticMarkup(
        createElement(
          IntlProvider,
          { locale: "en", messages: everyMessage },
          createElement(MarkStack, { agents: marks.placed, count: marks.count }),
        ),
      );
      return html.replace(/<[^>]*>/gu, "");
    };
    expect([11, 12].map(textOf)).toEqual(["AA+9", "AA9+"]);
  });
});
