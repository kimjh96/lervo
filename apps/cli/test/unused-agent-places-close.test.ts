import { access, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { listConversationWorkspaceGenerations } from "@lervo/agent-workforce";

import { conversationCleanupAttentionItems } from "../src/conversation-cleanup-attention.js";
import {
  conversationCleanupReportPath,
  readConversationCleanupReport,
} from "../src/conversation-cleanup-report.js";
import { hostedLaunchEvictionsPath } from "../src/hosted-launch-evictions.js";
import { hostedLaunchRecordsPath, type HostedLaunchRecord } from "../src/hosted-launch-records.js";
import type { UnusedPlace } from "../src/hosted-workspace-retire.js";
import { UNUSED_PLACE_REST_MS } from "../src/unused-agent-places.js";
import {
  closeUnusedPlaces,
  hostUnusedPlaceClosing,
  MAXIMUM_PLACES_PER_START,
  type UnusedPlaceClosing,
} from "../src/unused-agent-places-close.js";
import { claimFixture, git, type ClaimFixture } from "./conversation-claim-fixture.js";

const place = (name: string): UnusedPlace => ({
  place: { workspaceId: name, projectId: "prj_1", branch: `lervo/${name}` },
  worktree: `/w/${name}`,
});

const NONE = { closed: 0, kept: 0, used: 0, unowned: 0, unread: 0, waiting: 0 };

describe("closing the places agents left, once per start (ADR-0869)", () => {
  it("counts what closed, what was left, and what it could not read, and goes on", async () => {
    const port: UnusedPlaceClosing = {
      projects: async () => ["unreadable", "read"],
      find: async (projectId) => {
        if (projectId === "unreadable") throw new Error("the records do not read");
        return { unused: ["goes", "left", "refused"].map(place), unowned: ["/w/nobody"] };
      },
      close: async ({ worktree }) => {
        if (worktree === "/w/refused") throw new Error("a program runs in it");
        return worktree === "/w/left" ? "kept" : "closed";
      },
    };
    expect(await closeUnusedPlaces(port)).toEqual({
      ...NONE,
      closed: 1,
      kept: 2,
      unowned: 1,
      unread: 1,
    });
  });

  it("closes none that a session took up again since it was found", async () => {
    let looks = 0;
    const closed: string[] = [];
    const outcome = await closeUnusedPlaces({
      projects: async () => ["prj_1"],
      find: async () => ({ unused: looks++ === 0 ? [place("back")] : [], unowned: [] }),
      close: async ({ worktree }, assertUnused) => {
        await assertUnused();
        closed.push(worktree);
        return "closed";
      },
    });
    expect(outcome).toEqual({ ...NONE, used: 1 });
    expect(closed).toEqual([]);
  });

  it("leaves what is past the bound of one start to the next", async () => {
    const unused = Array.from({ length: MAXIMUM_PLACES_PER_START + 2 }, (_, at) => place(`p${at}`));
    const outcome = await closeUnusedPlaces({
      projects: async () => ["prj_1"],
      find: async () => ({ unused, unowned: [] }),
      close: async () => "closed",
    });
    expect(outcome).toEqual({ ...NONE, closed: MAXIMUM_PLACES_PER_START, waiting: 2 });
  });
});

describe("on a host's own records and worktrees", () => {
  let app: ClaimFixture | undefined;
  afterEach(async () => {
    vi.useRealTimers();
    await app?.cleanup();
    app = undefined;
  });

  const stands = (path: string) =>
    access(path).then(
      () => true,
      () => false,
    );

  it("closes a worktree whose launch record is gone, and touches no recorded one", async () => {
    app = await claimFixture();
    const { repository, first, second } = app;
    const recordsPath = hostedLaunchRecordsPath();
    const file = JSON.parse(await readFile(recordsPath, "utf8")) as {
      records: HostedLaunchRecord[];
    };
    const records = file.records.filter(({ workspaceId }) => workspaceId !== second.workspaceId);
    expect(records.length).toBeLessThan(file.records.length);
    await writeFile(recordsPath, JSON.stringify({ ...file, records }), { mode: 0o600 });

    // Its coordination record changed just now, so it may still be being prepared.
    expect(await closeUnusedPlaces(hostUnusedPlaceClosing())).toEqual(NONE);
    expect(await stands(second.worktree)).toBe(true);

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + UNUSED_PLACE_REST_MS });
    expect(await closeUnusedPlaces(hostUnusedPlaceClosing())).toEqual({ ...NONE, closed: 1 });
    expect(await stands(second.worktree)).toBe(false);
    expect(await stands(first.worktree)).toBe(true);
    const states = await listConversationWorkspaceGenerations(repository, second.workspaceId);
    expect(states.map(({ state }) => state)).toEqual(["removed"]);
    expect(await git(repository, "for-each-ref", "refs/lervo/closed/")).not.toBe("");
  }, 60_000);

  const launchRecords = async () =>
    JSON.parse(await readFile(hostedLaunchRecordsPath(), "utf8")) as {
      records: HostedLaunchRecord[];
    };

  /** One agent's older and newer place in the first conversation, a day after both were made. */
  async function twoPlaces() {
    app = await claimFixture();
    const { root, repository, first, second: older } = app;
    const newer = await app.startConversation("Newer place", "Noel");
    const file = await launchRecords();
    const places = new Set([older.workspaceId, newer.workspaceId]);
    const records = file.records.map((record) =>
      places.has(record.workspaceId)
        ? { ...record, room: first.workspaceId, agentId: older.leadAgentId }
        : record,
    );
    await writeFile(hostedLaunchRecordsPath(), JSON.stringify({ ...file, records }), {
      mode: 0o600,
    });
    const branch = records.find(({ workspaceId }) => workspaceId === older.workspaceId)!.branch;
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + UNUSED_PLACE_REST_MS });
    const retired = async () =>
      (await launchRecords()).records.some(
        ({ workspaceId, retiredAt }) =>
          workspaceId === older.workspaceId && retiredAt !== undefined,
      );
    return { repository, older, newer, branch, retired, review: resolve(root, "owner-review") };
  }
  const start = () => closeUnusedPlaces(hostUnusedPlaceClosing());

  it("closes the older place of an agent, and not the one it works in", async () => {
    const { older, newer, retired } = await twoPlaces();
    expect(await start()).toEqual({ ...NONE, closed: 1 });
    expect(await stands(older.worktree)).toBe(false);
    expect(await stands(newer.worktree)).toBe(true);
    expect(await retired()).toBe(true);
  }, 60_000);

  it("leaves a folder of the owner's that has the branch of a place that is gone", async () => {
    const { repository, older, branch, review } = await twoPlaces();
    await git(repository, "worktree", "remove", "--force", older.worktree);
    await git(repository, "worktree", "add", review, branch);
    expect(await start()).toEqual(NONE);
    expect(await stands(review)).toBe(true);
  }, 60_000);

  it("leaves the main checkout, unlisted, when it has the branch of a place that is gone", async () => {
    const { repository, older, branch, retired } = await twoPlaces();
    await git(repository, "worktree", "remove", "--force", older.worktree);
    await git(repository, "switch", branch);
    expect(await start()).toEqual(NONE);
    expect(await retired()).toBe(false);
    const report = await readConversationCleanupReport(conversationCleanupReportPath());
    expect(report.status === "read" ? report.report.kept : []).toEqual([]);
  }, 60_000);

  it("closes a place whose branch the owner has open elsewhere, and leaves that one", async () => {
    const { repository, older, branch, review, retired } = await twoPlaces();
    await git(older.worktree, "switch", "--detach");
    await git(repository, "worktree", "add", review, branch);
    expect(await start()).toEqual({ ...NONE, closed: 1 });
    expect(await stands(older.worktree)).toBe(false);
    expect(await retired()).toBe(true);
    expect(await start()).toEqual(NONE);
    expect(await stands(review)).toBe(true);
    expect(await git(review, "branch", "--show-current")).toBe(branch);
  }, 60_000);

  it("lists a place with uncommitted work without calling its conversation finished", async () => {
    const { older } = await twoPlaces();
    await writeFile(resolve(older.worktree, "src/a.ts"), "export const a = 2;\n");
    expect(await start()).toEqual({ ...NONE, kept: 1 });
    const reading = await readConversationCleanupReport(conversationCleanupReportPath());
    const { projectId } = (await launchRecords()).records[0]!;
    const [item] = conversationCleanupAttentionItems(reading, projectId, new Date());
    expect(item).toMatchObject({ path: older.worktree, reason: "uncommitted_changes" });
    expect(item?.instruction).toMatch(/^No agent worked in the folder of /u);
    expect(item?.instruction).not.toContain("is finished");
  }, 60_000);

  const spoilRecords = async (spoil: (record: HostedLaunchRecord) => unknown) => {
    const file = await launchRecords();
    const records = file.records.map(spoil);
    await writeFile(hostedLaunchRecordsPath(), JSON.stringify({ ...file, records }), {
      mode: 0o600,
    });
  };
  const tear = async () => {
    const whole = await readFile(hostedLaunchRecordsPath(), "utf8");
    await writeFile(hostedLaunchRecordsPath(), whole.slice(0, -20), { mode: 0o600 });
  };

  it("closes nothing while one launch record has a shape it does not know", async () => {
    app = await claimFixture();
    const { first, second } = app;
    await spoilRecords((record) =>
      record.workspaceId === second.workspaceId ? { ...record, access: "review" } : record,
    );
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + UNUSED_PLACE_REST_MS });
    expect(await start()).toEqual({ ...NONE, unread: 1 });
    expect([await stands(first.worktree), await stands(second.worktree)]).toEqual([true, true]);
  }, 60_000);

  it("closes nothing while the launch-record file does not read", async () => {
    app = await claimFixture();
    const { first, second } = app;
    await tear();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + UNUSED_PLACE_REST_MS });
    expect(await start()).toEqual({ ...NONE, unread: 1 });
    expect([await stands(first.worktree), await stands(second.worktree)]).toEqual([true, true]);
  }, 60_000);

  it("closes nothing while the notes of records that left do not read", async () => {
    const { older } = await twoPlaces();
    await writeFile(hostedLaunchEvictionsPath(hostedLaunchRecordsPath()), "{", { mode: 0o600 });
    expect(await start()).toEqual({ ...NONE, unread: 1 });
    expect(await stands(older.worktree)).toBe(true);
  }, 60_000);

  it.each([
    // The record that still read names its worktree again; the one cut off does not.
    ["does not read", tear, { unowned: 1 }],
    ["is gone", () => rm(hostedLaunchRecordsPath()), { unowned: 2 }],
    [
      "has records of an unknown shape",
      () => spoilRecords((record) => ({ ...record, access: "review" })),
      { unread: 1 },
    ],
  ])(
    "keeps every open conversation's worktree once a new one is recorded where the file %s",
    async (_name, spoil, counted) => {
      app = await claimFixture();
      const { first, second } = app;
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + UNUSED_PLACE_REST_MS });
      await spoil();
      const third = await app.startConversation("Third", "Noel");
      // Long after, too: no later start takes them for left.
      vi.setSystemTime(Date.now() + 2 * UNUSED_PLACE_REST_MS);
      expect(await start()).toEqual({ ...NONE, ...counted });
      expect(await start()).toEqual({ ...NONE, ...counted });
      for (const { worktree } of [first, second, third]) expect(await stands(worktree)).toBe(true);
    },
    90_000,
  );
});
