import { describe, expect, it } from "vitest";

import { finishedSubConversations, type LiveSessions } from "../src/features/workspaces/model";
import { endingOf } from "../src/features/workspaces/model/finished";
import {
  nearestListedAncestor,
  nestedRows,
  revealedRows,
} from "../src/features/workspaces/model/nesting";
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

  it("nests a sub-conversation whose parent was closed under the nearest listed ancestor", () => {
    // Juno's conversation came from a sub-conversation the owner closed (2026-11-29).
    const stranded = conversation("wsp_stranded", {
      parentWorkspaceId: "wsp_closed",
      ancestorWorkspaceIds: ["wsp_closed", "wsp_parent"],
    });
    const rows = nestedRows([stranded, other, parent], new Set());
    expect(rows.map((row) => [row.workspace.workspaceId, row.depth])).toEqual([
      ["wsp_other", 0],
      ["wsp_parent", 0],
      ["wsp_stranded", 1],
    ]);
    const listed = new Map([parent, other].map((workspace) => [workspace.workspaceId, workspace]));
    expect(nearestListedAncestor(stranded, listed)).toBe(parent);
    expect(nearestListedAncestor(orphan, listed)).toBeUndefined();
  });

  it("shows a sub-conversation of a sub-conversation beside its parent, under their top level", () => {
    const deeper = conversation("wsp_deeper", {
      parentWorkspaceId: "wsp_shape",
      ancestorWorkspaceIds: ["wsp_shape", "wsp_parent"],
    });
    const rows = nestedRows([deeper, parent, shape], new Set());
    expect(rows.map((row) => [row.workspace.workspaceId, row.depth])).toEqual([
      ["wsp_parent", 0],
      ["wsp_deeper", 1],
      ["wsp_shape", 1],
    ]);
  });

  it("keeps conversations whose parents name each other at the top level", () => {
    const left = conversation("wsp_left", { parentWorkspaceId: "wsp_right" });
    const right = conversation("wsp_right", { parentWorkspaceId: "wsp_left" });
    const rows = nestedRows([left, right], new Set());
    expect(rows.map((row) => [row.workspace.workspaceId, row.depth])).toEqual([
      ["wsp_left", 0],
      ["wsp_right", 0],
    ]);
  });

  it("names the sub-conversations an unfold shows, and none for a fold", () => {
    const open = nestedRows([parent, shape, screens, other], new Set());
    expect([...revealedRows(new Set(["wsp_parent"]), new Set(), open)]).toEqual([
      "wsp_shape",
      "wsp_screens",
    ]);
    expect(revealedRows(new Set(), new Set(["wsp_parent"]), open).size).toBe(0);
    expect(revealedRows(new Set(["wsp_other"]), new Set(), open).size).toBe(0);
  });

  it("hides a folded parent's sub-conversations but keeps them as its children", () => {
    const rows = nestedRows([parent, shape, screens], new Set(["wsp_parent"]));
    expect(rows.map((row) => row.workspace.workspaceId)).toEqual(["wsp_parent"]);
    expect(rows[0]?.children).toHaveLength(2);
  });

  it("closes a sub-conversation only when its work is done, nothing in it works, and no one reads it", () => {
    const done = { ...shape, doneAt: "2026-11-29T03:00:00Z" } as Workspace;
    const working = { ...screens, doneAt: "2026-11-29T03:00:00Z" } as Workspace;
    const statuses = { "s-wsp_shape": "idle", "s-wsp_screens": "working" };
    const ids = (selected: string | null, backgrounds: object = {}) => {
      const live = { statuses, backgrounds } as LiveSessions;
      return finishedSubConversations([parent, done, working, other], live, selected).map(
        (workspace) => workspace.workspaceId,
      );
    };
    expect(ids(null)).toEqual(["wsp_shape"]);
    expect(ids("wsp_shape")).toEqual([]);
    // A close would stop a command that outlived the last turn (Bora, pli_e9b56a26).
    const task = { id: "t", kind: "command", description: "Run the tests", startedAtMs: 1 };
    expect(ids(null, { "s-wsp_shape": { tasks: [task] } })).toEqual([]);
    // A time an agent waits for runs nothing, so it keeps no finished conversation open.
    const wait = { on: "time", itemId: "pli_1", title: "Look", since: "", until: "" };
    const waiting = {
      ...done,
      sessions: [{ agentId: "agt_a", sessionId: "s-wsp_shape", access: "write", waits: [wait] }],
    } as Workspace;
    const live = { statuses, backgrounds: {} } as LiveSessions;
    expect(finishedSubConversations([waiting], live, null)).toEqual([waiting]);
  });

  it("tells one ending of its work from the next, so a kept conversation is tried again", () => {
    const first = endingOf({ workspaceId: "wsp_a", doneAt: "2026-11-29T03:00:00Z" });
    expect(endingOf({ workspaceId: "wsp_a", doneAt: "2026-11-29T03:00:00Z" })).toBe(first);
    expect(endingOf({ workspaceId: "wsp_a", doneAt: "2026-11-29T04:00:00Z" })).not.toBe(first);
  });
});
