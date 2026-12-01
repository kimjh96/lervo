import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  clearRetiringMark,
  forgetSweptMark,
  markConversationRetired,
  markConversationRetiring,
  type RestoreData,
  sweptMarkOf,
} from "../src/conversation-sweep-marks.js";
import {
  type HostedLaunchRecord,
  markHostedWorkspaceRetired,
  projectWorkspaceBranches,
  recordHostedLaunch,
} from "../src/hosted-launch-records.js";
import { retainRecords } from "../src/hosted-launch-retention.js";
import type { SweptMark } from "../src/swept-mark.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function recordsPath(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-sweep-marks-"));
  roots.push(root);
  return resolve(root, "hosted-launches.json");
}

function launch(workspaceId: string, sessionId: string, preparedAt: string): HostedLaunchRecord {
  return {
    schemaVersion: 1,
    workspaceId,
    sessionId,
    provider: "claude",
    projectId: "prj_0123456789abcdef",
    branch: `lervo/${workspaceId}`,
    conversationMode: "native",
    argumentDigest: `sha256:${"a".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt,
  };
}

const free = async () => true;

const restore: RestoreData = {
  path: "/work/lervo-fix",
  branch: "lervo/fix-the-footer-1a2b3c",
  head: "0123456789abcdef0123456789abcdef01234567",
  workstreamCopy: { path: "/state/copies/wsp_a.json", contentHash: `sha256:${"0".repeat(64)}` },
};

const input = {
  since: "2026-12-01T10:00:00.000Z",
  at: "2026-12-01T10:01:00.000Z",
  restore,
  stillFree: free,
};

async function records(path: string): Promise<HostedLaunchRecord[]> {
  return (JSON.parse(await readFile(path, "utf8")) as { records: HostedLaunchRecord[] }).records;
}

describe("the sweep's marks on launch records", () => {
  it("marks every record of the workspace retiring with its restore data, then retired", async () => {
    const path = await recordsPath();
    await recordHostedLaunch(path, launch("wsp_a", "lead", "2026-12-01T09:00:00.000Z"));
    await recordHostedLaunch(path, launch("wsp_a", "reader", "2026-12-01T09:30:00.000Z"));
    await recordHostedLaunch(path, launch("wsp_b", "other", "2026-12-01T09:40:00.000Z"));
    await expect(
      markConversationRetiring(path, "wsp_a", {
        since: "2026-12-01T10:00:00.000Z",
        at: "2026-12-01T10:01:00.000Z",
        restore,
        stillFree: free,
      }),
    ).resolves.toEqual({ marked: true });
    const swept = (await records(path)).map((record) => [record.sessionId, record.swept?.state]);
    expect(swept).toEqual([
      ["lead", "retiring"],
      ["reader", "retiring"],
      ["other", undefined],
    ]);
    // The owner's own mark stays untouched, so a mention can tell a sweep from the owner.
    expect((await records(path)).every((record) => record.retiredAt === undefined)).toBe(true);
    expect(await projectWorkspaceBranches(path, "prj_0123456789abcdef")).toEqual(
      new Map([
        ["wsp_a", "lervo/wsp_a"],
        ["wsp_b", "lervo/wsp_b"],
      ]),
    );

    await markConversationRetired(path, "wsp_a", "2026-12-01T10:02:00.000Z");
    await expect(sweptMarkOf(path, "wsp_a")).resolves.toEqual({
      state: "retired",
      at: "2026-12-01T10:02:00.000Z",
      ...restore,
    });
    // A retired workspace leaves the project's open branches, as an owner-retired one does.
    expect(await projectWorkspaceBranches(path, "prj_0123456789abcdef")).toEqual(
      new Map([["wsp_b", "lervo/wsp_b"]]),
    );
  });

  it("refuses a workspace launched since the check began, retired by the owner, or marked", async () => {
    const path = await recordsPath();
    await recordHostedLaunch(path, launch("wsp_new", "lead", "2026-12-01T10:00:30.000Z"));
    await recordHostedLaunch(path, launch("wsp_owner", "lead2", "2026-12-01T09:00:00.000Z"));
    await markHostedWorkspaceRetired(path, "wsp_owner", "2026-12-01T09:30:00.000Z");

    await expect(markConversationRetiring(path, "wsp_new", input)).resolves.toEqual({
      marked: false,
      reason: "launched_since",
    });
    await expect(markConversationRetiring(path, "wsp_owner", input)).resolves.toEqual({
      marked: false,
      reason: "owner_retired",
    });
    await expect(markConversationRetiring(path, "wsp_missing", input)).resolves.toEqual({
      marked: false,
      reason: "unknown",
    });
    await recordHostedLaunch(path, launch("wsp_old", "lead3", "2026-12-01T08:00:00.000Z"));
    await markConversationRetiring(path, "wsp_old", input);
    await expect(markConversationRetiring(path, "wsp_old", input)).resolves.toEqual({
      marked: false,
      reason: "already_marked",
    });
    expect((await records(path)).filter((record) => record.swept !== undefined)).toHaveLength(1);
  });

  it("finds the mark from the workspace ID alone, on a reader's record with no lead record", async () => {
    const path = await recordsPath();
    await recordHostedLaunch(path, {
      ...launch("wsp_a", "reader", "2026-12-01T09:00:00.000Z"),
      access: "read",
      swept: { state: "retired", at: "2026-12-01T10:02:00.000Z", ...restore },
    });
    await expect(sweptMarkOf(path, "wsp_a")).resolves.toMatchObject({ state: "retired" });
  });

  it("clears only a retiring mark, and forgets a retired one only after a restore", async () => {
    const path = await recordsPath();
    await recordHostedLaunch(path, launch("wsp_a", "lead", "2026-12-01T09:00:00.000Z"));
    await markConversationRetiring(path, "wsp_a", input);
    await clearRetiringMark(path, "wsp_a");
    await expect(sweptMarkOf(path, "wsp_a")).resolves.toBeNull();
    expect((await records(path))[0]).not.toHaveProperty("swept");

    // A retired mark holds what brings the worktree back, so the next sweep never clears it.
    await markConversationRetiring(path, "wsp_a", input);
    await markConversationRetired(path, "wsp_a", "2026-12-01T10:02:00.000Z");
    await clearRetiringMark(path, "wsp_a");
    await expect(sweptMarkOf(path, "wsp_a")).resolves.toMatchObject({ state: "retired" });
    await forgetSweptMark(path, "wsp_a");
    await expect(sweptMarkOf(path, "wsp_a")).resolves.toBeNull();
  });

  it("refuses under the lock when the sweep's last check says the conversation is not free", async () => {
    const path = await recordsPath();
    await recordHostedLaunch(path, launch("wsp_a", "lead", "2026-12-01T09:00:00.000Z"));
    let asked = 0;
    await expect(
      markConversationRetiring(path, "wsp_a", {
        ...input,
        stillFree: async () => {
          asked += 1;
          return false;
        },
      }),
    ).resolves.toEqual({ marked: false, reason: "not_free" });
    expect(asked).toBe(1);
    await expect(sweptMarkOf(path, "wsp_a")).resolves.toBeNull();
  });

  it("keeps a sweep removal's record past the bound for 30 days, then lets it leave first", () => {
    const now = Date.parse("2026-12-31T00:00:00.000Z");
    const swept = (workspaceId: string, state: SweptMark["state"], at: string) => ({
      ...launch(workspaceId, workspaceId, "2026-11-01T00:00:00.000Z"),
      swept: { state, at, ...restore },
    });
    const old = swept("wsp_old", "retired", "2026-11-30T00:00:00.000Z");
    const recent = swept("wsp_recent", "retired", "2026-12-20T00:00:00.000Z");
    const retiring = swept("wsp_retiring", "retiring", "2026-11-01T00:00:00.000Z");
    const owner = {
      ...launch("wsp_owner", "wsp_owner", "2026-11-01T00:00:00.000Z"),
      retiredAt: "2026-12-30T00:00:00.000Z",
    };
    const open = launch("wsp_open", "wsp_open", "2026-12-30T00:00:00.000Z");
    const kept = retainRecords([old, owner, recent, retiring, open], 3, now).kept;
    expect(kept.map((record) => record.workspaceId)).toEqual([
      "wsp_recent",
      "wsp_retiring",
      "wsp_open",
    ]);
  });
});
