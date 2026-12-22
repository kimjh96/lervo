import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  HOSTED_LAUNCH_RECORD_LIMIT,
  type HostedLaunchRecord,
  markHostedWorkspaceRetired,
  recordHostedLaunch,
} from "../src/hosted-launch-records.js";
import { roomSessionRecords } from "../src/hosted-launch-conversations.js";
import { hostedLaunchEvictions } from "../src/hosted-launch-evictions.js";
import { retainRecords } from "../src/hosted-launch-retention.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function recordsPath(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-launch-retention-"));
  roots.push(root);
  return resolve(root, "hosted-launches.json");
}

let prepared = 0;

/** A launch of `sessionId` by `agentId` in `workspaceId`, a member of `room` when given. */
function launch(
  workspaceId: string,
  sessionId: string,
  agentId: string,
  room?: string,
): HostedLaunchRecord {
  prepared += 1;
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
    preparedAt: new Date(prepared * 1000).toISOString(),
    agentId,
    ...(room === undefined ? {} : { room }),
  };
}

/** Launches of `count` one-agent conversations, each with its own session. */
function others(count: number, prefix = "other"): HostedLaunchRecord[] {
  return Array.from({ length: count }, (_value, index) =>
    launch(`wsp_${prefix}${index}`, `${prefix}-${index}`, `agt_${prefix}${index}`),
  );
}

/** Launches of `count` one-agent conversations removed since. */
function retired(count: number, prefix = "retired"): HostedLaunchRecord[] {
  return others(count, prefix).map((record) => ({
    ...record,
    retiredAt: "2026-11-29T12:00:00.000Z",
  }));
}

const sessionsOf = (records: readonly HostedLaunchRecord[]) =>
  records.map((record) => record.sessionId);

const retainedRecords = (records: readonly HostedLaunchRecord[], limit: number) =>
  retainRecords(records, limit).kept;

describe("which hosted launch records stay", () => {
  it("keeps only the last launch of each session, in order", () => {
    const first = launch("wsp_a", "lead", "agt_lead");
    const member = launch("wsp_m", "member", "agt_member", "wsp_a");
    const resumed = { ...first, preparedAt: "2026-11-29T10:00:00.000Z" };
    expect(retainedRecords([first, member, resumed], 10)).toEqual([member, resumed]);
  });

  it("never drops the newest record of an open conversation's lead or member, whatever its place", () => {
    const member = launch("wsp_m", "member", "agt_member", "wsp_a");
    const lead = launch("wsp_a", "lead", "agt_lead");
    // The member's record comes before the lead's and before everything newer.
    const records = [member, ...retired(5, "older"), lead, ...retired(5, "newer")];
    const kept = retainedRecords(records, 6);
    expect(sessionsOf(kept)).toEqual([
      "member",
      "lead",
      "newer-1",
      "newer-2",
      "newer-3",
      "newer-4",
    ]);
  });

  it("drops a member's older session in the same workspace and keeps one in another workspace", () => {
    // Haru's session in the axli conversation stopped, and a new one opened in a new workspace.
    const lead = launch("wsp_a", "lead", "agt_lead");
    const before = launch("wsp_m1", "member-old", "agt_member", "wsp_a");
    const replaced = launch("wsp_m2", "member-cli", "agt_member", "wsp_a");
    const current = launch("wsp_m2", "member-new", "agt_member", "wsp_a");
    const kept = retainedRecords([lead, before, replaced, current, ...retired(4)], 6);
    expect(sessionsOf(kept)).toEqual([
      "lead",
      "member-old",
      "member-new",
      "retired-1",
      "retired-2",
      "retired-3",
    ]);
  });

  it("drops a retired conversation's records before an open one's", () => {
    const retiredAt = "2026-11-29T12:00:00.000Z";
    const retired = [
      { ...launch("wsp_r", "retired-lead", "agt_lead"), retiredAt },
      { ...launch("wsp_rm", "retired-member", "agt_member", "wsp_r"), retiredAt },
    ];
    const open = others(4, "open");
    const kept = retainedRecords([...retired, ...open], 4);
    expect(sessionsOf(kept)).toEqual(sessionsOf(open));
  });

  it("never keeps more than the bound, even when every record is an open conversation's", () => {
    const records = others(10);
    const kept = retainedRecords(records, 4);
    expect(sessionsOf(kept)).toEqual(sessionsOf(records.slice(-4)));
  });

  it("drops the idlest open conversations' members first, and every lead only after them", () => {
    // A main conversation left open overnight, its member's record the oldest of all.
    const idleMember = launch("wsp_im", "idle-member", "agt_idle_member", "wsp_idle");
    const idleLead = launch("wsp_idle", "idle-lead", "agt_idle_lead");
    const member = launch("wsp_m", "member", "agt_member", "wsp_a");
    const lead = launch("wsp_a", "lead", "agt_lead");
    const busy = launch("wsp_bm", "busy-member", "agt_busy_member", "wsp_busy");
    const busyLead = launch("wsp_busy", "busy-lead", "agt_busy_lead");
    const records = [idleMember, idleLead, member, lead, busy, busyLead];
    const { kept, evicted } = retainRecords(records, 4);
    expect(sessionsOf(evicted)).toEqual(["idle-member", "member"]);
    expect(sessionsOf(kept)).toEqual(["idle-lead", "lead", "busy-member", "busy-lead"]);
    // Only once no member is left does a lead leave, the idlest conversation's first.
    expect(sessionsOf(retainRecords(records, 2).kept)).toEqual(["lead", "busy-lead"]);
  });
});

describe("a conversation that lost a member's workspace to the bound", () => {
  const forgotten = (records: readonly HostedLaunchRecord[]) =>
    sessionsOf(records.filter((record) => record.membersForgotten === true));

  it("says so on the records that stay, removed or open", () => {
    const at = { retiredAt: "2026-12-22T12:00:00.000Z" };
    const member = { ...launch("wsp_m", "member", "agt_member", "wsp_a"), ...at };
    const lead = { ...launch("wsp_a", "lead", "agt_lead"), ...at };
    expect(forgotten(retainedRecords([member, lead, ...others(2)], 4))).toEqual([]);
    expect(forgotten(retainedRecords([member, lead, ...others(2)], 3))).toEqual(["lead"]);

    const openMember = launch("wsp_om", "open-member", "agt_open_member", "wsp_o");
    const openLead = launch("wsp_o", "open-lead", "agt_open_lead");
    expect(forgotten(retainedRecords([openMember, openLead, ...others(2)], 3))).toEqual([
      "open-lead",
    ]);
  });

  it("keeps saying so when its lead starts another session and the marked record leaves", () => {
    const marked = { ...launch("wsp_a", "lead", "agt_lead"), membersForgotten: true as const };
    const next = launch("wsp_a", "next", "agt_lead");
    const kept = retainedRecords([marked, next, ...others(1)], 2);
    expect(sessionsOf(kept)).toEqual(["next", "other-0"]);
    expect(forgotten(kept)).toEqual(["next"]);
  });

  it("does not say so while another session's record names the member's workspace", () => {
    const old = launch("wsp_m", "old", "agt_member", "wsp_a");
    const now = launch("wsp_m", "now", "agt_member", "wsp_a");
    const lead = launch("wsp_a", "lead", "agt_lead");
    const kept = retainedRecords([old, now, lead], 2);
    expect(sessionsOf(kept)).toEqual(["now", "lead"]);
    expect(forgotten(kept)).toEqual([]);
  });
});

describe("the hosted launch records file", () => {
  it("keeps a member's only record past the bound while its conversation is open", async () => {
    const path = await recordsPath();
    await recordHostedLaunch(path, launch("wsp_a", "lead", "agt_lead"));
    await recordHostedLaunch(path, launch("wsp_m", "member", "agt_member", "wsp_a"));
    for (const record of retired(HOSTED_LAUNCH_RECORD_LIMIT))
      await recordHostedLaunch(path, record);
    const file = JSON.parse(await readFile(path, "utf8")) as { records: HostedLaunchRecord[] };
    expect(file.records).toHaveLength(HOSTED_LAUNCH_RECORD_LIMIT);
    expect(sessionsOf(await roomSessionRecords(path, "wsp_a"))).toEqual(["lead", "member"]);

    // Once the conversation and its member's workspace retire, their records leave first.
    await markHostedWorkspaceRetired(path, "wsp_m", "2026-11-29T12:00:00.000Z");
    await markHostedWorkspaceRetired(path, "wsp_a", "2026-11-29T12:00:00.000Z");
    await recordHostedLaunch(path, launch("wsp_b", "next", "agt_next"));
    await recordHostedLaunch(path, launch("wsp_c", "after", "agt_after"));
    expect(await roomSessionRecords(path, "wsp_a")).toEqual([]);
  });

  it("notes each record an open conversation lost to a full bound, and none for a retired one", async () => {
    const path = await recordsPath();
    await recordHostedLaunch(path, launch("wsp_a", "lead", "agt_lead"));
    await recordHostedLaunch(path, launch("wsp_m", "member", "agt_member", "wsp_a"));
    for (const record of retired(HOSTED_LAUNCH_RECORD_LIMIT))
      await recordHostedLaunch(path, record);
    expect(await hostedLaunchEvictions(path)).toEqual([]);
    for (const record of others(HOSTED_LAUNCH_RECORD_LIMIT - 2))
      await recordHostedLaunch(path, record);
    expect(await hostedLaunchEvictions(path)).toEqual([]);
    await recordHostedLaunch(path, launch("wsp_full", "full", "agt_full"));
    expect(await hostedLaunchEvictions(path)).toEqual([
      {
        at: expect.any(String),
        conversationId: "wsp_a",
        workspaceId: "wsp_m",
        agentId: "agt_member",
        lead: false,
      },
    ]);
  });

  it("loses no launch when several processes record at once", async () => {
    const path = await recordsPath();
    const records = others(24, "parallel");
    await Promise.all(records.map((record) => recordHostedLaunch(path, record)));
    const file = JSON.parse(await readFile(path, "utf8")) as { records: HostedLaunchRecord[] };
    expect(new Set(sessionsOf(file.records))).toEqual(new Set(sessionsOf(records)));
  });
});
