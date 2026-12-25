import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { WorktreeState } from "../src/conversation-worktree-state.js";
import { retryLeftWorktrees } from "../src/left-worktree-retry.js";

const REMOVE: WorktreeState = { kind: "remove", carry: [], commits: [] };
const LEAVE: WorktreeState = { kind: "leave", reason: "ignored_files" };
const OPEN: WorktreeState = { kind: "open", reason: "uncommitted_changes" };

let base = "";
let reportPath = "";

beforeEach(async () => {
  base = await mkdtemp(resolve(tmpdir(), "lervo-left-retry-"));
  reportPath = resolve(base, "conversation-cleanup.json");
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const workspace = (digit: string) => `wsp_${digit.repeat(24)}`;

/** A report that lists `left` worktrees, each `[workspace, folder, closed]`, the folders made. */
async function report(
  left: [string, string, boolean][],
  more: { agentLeft?: true } = {},
): Promise<Record<string, string>> {
  const paths: Record<string, string> = {};
  const kept = [];
  for (const [workspaceId, folder, closed] of left) {
    const path = resolve(base, folder);
    if (folder !== "gone") await mkdir(path, { recursive: true });
    paths[folder] = path;
    kept.push({
      workspaceId,
      projectId: "prj_retry",
      path,
      title: folder,
      closed,
      reason: "ignored_files",
      since: "2026-12-03T00:00:00.000Z",
      ...more,
    });
  }
  const content = { schemaVersion: 1, acknowledgedAt: null, removed: [], kept };
  await writeFile(reportPath, JSON.stringify(content), { mode: 0o600 });
  return paths;
}

function retry(states: Record<string, WorktreeState>, refuses: string[] = []) {
  const closed: string[] = [];
  const outcome = retryLeftWorktrees({
    reportPath,
    state: async (path) => states[path] ?? LEAVE,
    close: async (workspaceId) => {
      if (refuses.includes(workspaceId)) throw new Error("refused");
      closed.push(workspaceId);
    },
  });
  return { outcome, closed };
}

describe("closing again what a close left (ADR-0703)", () => {
  it("tries no place an agent left, which no conversation closed with (ADR-0869)", async () => {
    const paths = await report([[workspace("1"), "place", true]], { agentLeft: true });
    const { outcome, closed } = retry({ [paths.place!]: REMOVE });
    expect(await outcome).toEqual({ closedAgain: [], refused: [] });
    expect(closed).toEqual([]);
  });

  it("closes again each closed conversation whose every left worktree would go now", async () => {
    const paths = await report([
      [workspace("1"), "lead", true],
      [workspace("1"), "member", true],
      [workspace("2"), "only", true],
      [workspace("3"), "held", true],
    ]);
    const { outcome, closed } = retry({
      [paths.lead!]: REMOVE,
      [paths.member!]: REMOVE,
      [paths.only!]: REMOVE,
      [paths.held!]: LEAVE,
    });
    expect(await outcome).toEqual({ closedAgain: [workspace("1"), workspace("2")], refused: [] });
    expect(closed).toEqual([workspace("1"), workspace("2")]);
  });

  it("leaves a conversation alone while any worktree it left would still stay or holds work", async () => {
    const paths = await report([
      [workspace("1"), "lead", true],
      [workspace("1"), "member", true],
      [workspace("2"), "busy", true],
    ]);
    const { outcome, closed } = retry({
      [paths.lead!]: REMOVE,
      [paths.member!]: LEAVE,
      [paths.busy!]: OPEN,
    });
    expect(await outcome).toEqual({ closedAgain: [], refused: [] });
    expect(closed).toEqual([]);
  });

  it("never closes a conversation that is open, and skips a left folder already gone", async () => {
    const paths = await report([
      [workspace("1"), "open", false],
      [workspace("2"), "gone", true],
    ]);
    const { outcome, closed } = retry({ [paths.open!]: REMOVE, [paths.gone!]: REMOVE });
    expect(await outcome).toEqual({ closedAgain: [], refused: [] });
    expect(closed).toEqual([]);
  });

  it("says which closes were refused, and goes on with the rest", async () => {
    const paths = await report([
      [workspace("1"), "first", true],
      [workspace("2"), "second", true],
    ]);
    const { outcome, closed } = retry({ [paths.first!]: REMOVE, [paths.second!]: REMOVE }, [
      workspace("1"),
    ]);
    expect(await outcome).toEqual({ closedAgain: [workspace("2")], refused: [workspace("1")] });
    expect(closed).toEqual([workspace("2")]);
  });

  it("does nothing without a report it can read", async () => {
    await writeFile(reportPath, "not json");
    const { outcome, closed } = retry({});
    expect(await outcome).toEqual({ closedAgain: [], refused: [] });
    expect(closed).toEqual([]);
  });
});
