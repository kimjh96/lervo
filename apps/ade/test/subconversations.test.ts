import { describe, expect, it } from "vitest";

import { finishedSubConversations } from "../src/features/workspaces/model/finished";
import { nestedRows } from "../src/features/workspaces/model/nesting";
import type { Workspace } from "../src/features/workspaces/model/types";

const conversation = (workspaceId: string, extra: Partial<Workspace> = {}) =>
  ({ workspaceId, sessionId: `s-${workspaceId}`, ...extra }) as Workspace;

describe("sub-conversations in the sidebar (ADR-0666)", () => {
  const parent = conversation("wsp_parent");
  const shape = conversation("wsp_shape", { parentWorkspaceId: "wsp_parent" });
  const screens = conversation("wsp_screens", { parentWorkspaceId: "wsp_parent" });
  const orphan = conversation("wsp_orphan", { parentWorkspaceId: "wsp_closed" });
  const other = conversation("wsp_other");

  it("shows each sub-conversation under its parent, and one whose parent is gone at the top", () => {
    const rows = nestedRows([shape, other, parent, screens, orphan], new Set());
    expect(rows.map((row) => [row.workspace.workspaceId, row.depth])).toEqual([
      ["wsp_other", 0],
      ["wsp_parent", 0],
      ["wsp_shape", 1],
      ["wsp_screens", 1],
      ["wsp_orphan", 0],
    ]);
    expect(rows[1]?.children.map((child) => child.workspaceId)).toEqual([
      "wsp_shape",
      "wsp_screens",
    ]);
  });

  it("hides a folded parent's sub-conversations but keeps them as its children", () => {
    const rows = nestedRows([parent, shape, screens], new Set(["wsp_parent"]));
    expect(rows.map((row) => row.workspace.workspaceId)).toEqual(["wsp_parent"]);
    expect(rows[0]?.children).toHaveLength(2);
  });

  it("closes a sub-conversation only when its work is done, nothing in it works, and no one reads it", () => {
    const done = { ...shape, doneAt: "2026-11-29T03:00:00Z" } as Workspace;
    const working = { ...screens, doneAt: "2026-11-29T03:00:00Z" } as Workspace;
    const statuses = { "s-wsp_shape": "idle", "s-wsp_screens": "working" } as Parameters<
      typeof finishedSubConversations
    >[1];
    const ids = (selected: string | null) =>
      finishedSubConversations([parent, done, working, other], statuses, selected).map(
        (workspace) => workspace.workspaceId,
      );
    expect(ids(null)).toEqual(["wsp_shape"]);
    expect(ids("wsp_shape")).toEqual([]);
  });
});
