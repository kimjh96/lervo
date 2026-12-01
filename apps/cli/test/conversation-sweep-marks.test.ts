import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  clearSweptMark,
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

const restore: RestoreData = {
  path: "/work/lervo-fix",
  branch: "lervo/fix-the-footer-1a2b3c",
  head: "0123456789abcdef0123456789abcdef01234567",
  workstreamCopy: { path: "/state/copies/wsp_a.json", contentHash: `sha256:${"0".repeat(64)}` },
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
    const input = { since: "2026-12-01T10:00:00.000Z", at: "2026-12-01T10:01:00.000Z", restore };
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

  it("clears a retiring mark so the conversation is judged again", async () => {
    const path = await recordsPath();
    await recordHostedLaunch(path, launch("wsp_a", "lead", "2026-12-01T09:00:00.000Z"));
    await markConversationRetiring(path, "wsp_a", {
      since: "2026-12-01T10:00:00.000Z",
      at: "2026-12-01T10:01:00.000Z",
      restore,
    });
    await clearSweptMark(path, "wsp_a");
    await expect(sweptMarkOf(path, "wsp_a")).resolves.toBeNull();
    expect((await records(path))[0]).not.toHaveProperty("swept");
  });

  it("lets a swept-retired workspace leave first past the bound, but never a retiring one", () => {
    const at = "2026-12-01T10:00:00.000Z";
    const retiring = {
      ...launch("wsp_retiring", "retiring", "2026-12-01T01:00:00.000Z"),
      swept: { state: "retiring" as const, at, ...restore },
    };
    const retired = {
      ...launch("wsp_retired", "retired", "2026-12-01T02:00:00.000Z"),
      swept: { state: "retired" as const, at, ...restore },
    };
    const open = launch("wsp_open", "open", "2026-12-01T03:00:00.000Z");
    const kept = retainRecords([retiring, retired, open], 2).kept;
    expect(kept.map((record) => record.sessionId)).toEqual(["retiring", "open"]);
  });
});
