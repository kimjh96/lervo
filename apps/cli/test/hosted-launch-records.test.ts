import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { readPrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchEvictionsPath } from "../src/hosted-launch-evictions.js";
import {
  HOSTED_LAUNCH_RECORD_LIMIT,
  type HostedLaunchRecord,
  latestHostedLaunch,
  latestHostedLaunchOfAgent,
  markHostedWorkspaceRetired,
  recordHostedLaunch,
} from "../src/hosted-launch-records.js";
import {
  agentSessionRecords,
  roomSessionRecords,
  roomSessionsByAgent,
  memberWorkspacesOf,
  conversationsLedBy,
} from "../src/hosted-launch-conversations.js";
import { resolveHostedSessionAdapter } from "../src/hosted-session-adapters.js";

vi.mock("@lervo/repository-knowledge-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lervo/repository-knowledge-runtime")>();
  return { ...actual, readPrivateJsonFile: vi.fn(actual.readPrivateJsonFile) };
});

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function record(index: number, workspaceId = `wsp_${String(index).padStart(24, "0")}`) {
  return {
    schemaVersion: 1,
    workspaceId,
    sessionId: `session-${index}`,
    provider: "claude",
    projectId: "prj_0123456789abcdef",
    branch: `lervo/work-${index}`,
    conversationMode: "native",
    argumentDigest: `sha256:${"a".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date(index * 1000).toISOString(),
  } satisfies HostedLaunchRecord;
}

describe("hosted launch records", () => {
  it("keeps the newest records in an owner-only file and finds a workspace's latest", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-hosted-launches-"));
    roots.push(root);
    const path = resolve(root, "state", "hosted-launches.json");
    for (let index = 0; index < HOSTED_LAUNCH_RECORD_LIMIT + 2; index += 1)
      await recordHostedLaunch(path, record(index));
    await recordHostedLaunch(path, record(999, "wsp_000000000000000000000005"));
    expect(await latestHostedLaunch(path, "wsp_000000000000000000000000")).toBeNull();
    expect((await latestHostedLaunch(path, "wsp_000000000000000000000005"))?.sessionId).toBe(
      "session-999",
    );
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });
});

describe("a conversation's agents in the launch records", () => {
  it("leads with the writing session and lists each agent's newest session in joining order", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-hosted-rooms-"));
    roots.push(root);
    const path = resolve(root, "hosted-launches.json");
    const workspaceId = `wsp_${"1".repeat(24)}`;
    const lead = { ...record(1, workspaceId), agentId: "agt_elio", participants: ["agt_elio"] };
    await recordHostedLaunch(path, lead);
    await recordHostedLaunch(path, {
      ...record(2, workspaceId),
      agentId: "agt_arin",
      access: "read",
    });
    await recordHostedLaunch(path, {
      ...record(3, workspaceId),
      agentId: "agt_tarin",
      access: "read",
    });
    await recordHostedLaunch(path, {
      ...record(4, workspaceId),
      sessionId: "session-arin-resumed",
      agentId: "agt_arin",
      access: "read",
    });
    // A joined agent's newer record never becomes the conversation's lead.
    expect((await latestHostedLaunch(path, workspaceId))?.sessionId).toBe("session-1");
    expect(
      (await roomSessionRecords(path, workspaceId)).map((item) => [item.agentId, item.sessionId]),
    ).toEqual([
      ["agt_elio", "session-1"],
      ["agt_arin", "session-arin-resumed"],
      ["agt_tarin", "session-3"],
    ]);
  });

  it("counts a member's own workspace in its conversation, never as one it leads (ADR-0661)", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-hosted-members-"));
    roots.push(root);
    const path = resolve(root, "hosted-launches.json");
    const workspaceId = `wsp_${"2".repeat(24)}`;
    const memberWorkspace = `wsp_${"3".repeat(24)}`;
    await recordHostedLaunch(path, { ...record(1, workspaceId), agentId: "agt_bora" });
    await recordHostedLaunch(path, {
      ...record(2, memberWorkspace),
      branch: "lervo/machining-fix-abc123",
      agentId: "agt_machining",
      room: workspaceId,
    });
    expect(
      (await roomSessionRecords(path, workspaceId)).map((item) => [item.agentId, item.workspaceId]),
    ).toEqual([
      ["agt_bora", workspaceId],
      ["agt_machining", memberWorkspace],
    ]);
    expect(await memberWorkspacesOf(path, workspaceId)).toEqual([memberWorkspace]);
    expect(await conversationsLedBy(path, "agt_machining")).toEqual([]);
    expect(await conversationsLedBy(path, "agt_bora")).toEqual([workspaceId]);
    // The member's own workspace still finds its record, as retiring and sealing need.
    expect((await latestHostedLaunch(path, memberWorkspace))?.room).toBe(workspaceId);
  });
});

describe("an agent with several sessions in one conversation", () => {
  it("lists each agent's sessions, oldest first by the session's newest record", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-hosted-several-"));
    roots.push(root);
    const path = resolve(root, "hosted-launches.json");
    const workspaceId = `wsp_${"4".repeat(24)}`;
    const member = (index: number, sessionId: string) => ({
      ...record(index, `wsp_${String(index).padStart(24, "5")}`),
      sessionId,
      agentId: "agt_ciel",
      room: workspaceId,
    });
    await recordHostedLaunch(path, { ...record(1, workspaceId), agentId: "agt_elio" });
    await recordHostedLaunch(path, member(2, "ciel-first"));
    await recordHostedLaunch(path, member(3, "ciel-working"));
    await recordHostedLaunch(path, member(4, "ciel-third"));
    // The first session is prepared again, such as when the interface reopens its lane.
    await recordHostedLaunch(path, member(5, "ciel-first"));
    // A session of another conversation is not this one's.
    await recordHostedLaunch(path, { ...record(6), agentId: "agt_ciel" });

    expect([...(await roomSessionsByAgent(path, workspaceId))]).toEqual([
      ["agt_elio", ["session-1"]],
      ["agt_ciel", ["ciel-working", "ciel-third", "ciel-first"]],
    ]);
    // The newest record alone names the session that was prepared last, which may sit idle.
    expect(
      (await roomSessionRecords(path, workspaceId)).map((item) => [item.agentId, item.sessionId]),
    ).toEqual([
      ["agt_elio", "session-1"],
      ["agt_ciel", "ciel-first"],
    ]);
  });
});

describe("a session that continues another (ADR-0821)", () => {
  it("takes the continued session's place, so no choice of the agent's session finds it", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-hosted-continues-"));
    roots.push(root);
    const path = resolve(root, "hosted-launches.json");
    const workspaceId = `wsp_${"6".repeat(24)}`;
    const own = (index: number, sessionId: string) => ({
      ...record(index, workspaceId),
      sessionId,
      agentId: "agt_sena",
    });
    const sessions = async () =>
      (await agentSessionRecords(path, workspaceId, "agt_sena")).map((item) => item.sessionId);
    await recordHostedLaunch(path, own(1, "sena-other"));
    await recordHostedLaunch(path, own(2, "sena-long"));
    await recordHostedLaunch(path, own(3, "sena-long"));
    // Another workspace's record of the same ID is not this place's.
    await recordHostedLaunch(path, { ...record(4), sessionId: "sena-long", agentId: "agt_sena" });

    await recordHostedLaunch(path, { ...own(5, "sena-rotated"), continues: "sena-long" });
    expect(await sessions()).toEqual(["sena-other", "sena-rotated"]);
    expect(
      (await agentSessionRecords(path, record(4).workspaceId, "agt_sena")).map(
        (item) => item.sessionId,
      ),
    ).toEqual(["sena-long"]);
    // The launch that removes the continued transcript drops `continues`; nothing else leaves, and
    // the file still holds the continued session's record, marked by the session that continues it.
    await recordHostedLaunch(path, own(6, "sena-rotated"));
    expect(await sessions()).toEqual(["sena-other", "sena-rotated"]);
    const written = JSON.parse(await readFile(path, "utf8")) as { records: HostedLaunchRecord[] };
    expect(
      written.records
        .filter((item) => item.workspaceId === workspaceId)
        .map((item) => [item.sessionId, item.continues, item.continuedBy]),
    ).toEqual([
      ["sena-other", undefined, undefined],
      ["sena-long", undefined, "sena-rotated"],
      ["sena-rotated", undefined, undefined],
    ]);
  });

  it("never offers a continued session that an older Lervo left beside its successor", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-hosted-continued-pair-"));
    roots.push(root);
    const path = resolve(root, "hosted-launches.json");
    const workspaceId = `wsp_${"7".repeat(24)}`;
    const own = (index: number, sessionId: string) => ({
      ...record(index, workspaceId),
      sessionId,
      agentId: "agt_mira",
    });
    // Lervo 0.102.9 and earlier appended the rotated record and kept the one it continues.
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 1,
        records: [own(1, "mira-long"), { ...own(2, "mira-rotated"), continues: "mira-long" }],
      }),
      { mode: 0o600 },
    );
    const sessions = async () =>
      (await agentSessionRecords(path, workspaceId, "agt_mira")).map((item) => item.sessionId);

    expect(await sessions()).toEqual(["mira-rotated"]);
    expect((await latestHostedLaunchOfAgent(path, "agt_mira"))?.sessionId).toBe("mira-rotated");
    // A write keeps the continued session's record, which the move of old work records reads,
    // and reading still never offers it.
    await recordHostedLaunch(path, { ...record(3), agentId: "agt_other" });
    const written = JSON.parse(await readFile(path, "utf8")) as { records: HostedLaunchRecord[] };
    expect(written.records.map((item) => item.sessionId)).toEqual([
      "mira-long",
      "mira-rotated",
      "session-3",
    ]);
    expect(await sessions()).toEqual(["mira-rotated"]);
  });
});

describe("a write over launch records it cannot read or does not know", () => {
  const recordsPath = async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-hosted-unread-"));
    roots.push(root);
    return resolve(root, "hosted-launches.json");
  };
  const written = async (path: string) =>
    JSON.parse(await readFile(path, "utf8")) as { since?: string; records: unknown[] };

  it("moves a file that does not read aside with its bytes, and says when the new one began", async () => {
    const path = await recordsPath();
    const torn = '{"schemaVersion":1,"records":[{"workspaceId":"wsp_open"';
    await writeFile(path, torn, { mode: 0o600 });
    await recordHostedLaunch(path, record(1));
    const { since, records } = await written(path);
    expect(records).toEqual([record(1)]);
    expect(Date.parse(since ?? "")).not.toBeNaN();
    const aside = (await readdir(resolve(path, ".."))).filter((name) => name.includes(".unread-"));
    expect(aside).toHaveLength(1);
    expect(await readFile(resolve(path, "..", aside[0]!), "utf8")).toBe(torn);
    await recordHostedLaunch(path, record(2));
    expect((await written(path)).since).toBe(since);
  });

  it("goes on from the file, and moves nothing, when only the first read of it failed", async () => {
    const path = await recordsPath();
    await recordHostedLaunch(path, record(1));
    const { since } = await written(path);
    vi.mocked(readPrivateJsonFile).mockResolvedValueOnce({ status: "invalid" });
    await recordHostedLaunch(path, record(2));
    expect(await written(path)).toEqual({
      schemaVersion: 1,
      since,
      records: [record(1), record(2)],
    });
    expect(await readdir(resolve(path, ".."))).not.toContainEqual(
      expect.stringContaining(".unread-"),
    );
  });

  it("leaves notes of records that left as they are when they do not read", async () => {
    const path = await recordsPath();
    const full = Array.from({ length: HOSTED_LAUNCH_RECORD_LIMIT }, (_value, index) =>
      record(index),
    );
    await writeFile(path, JSON.stringify({ schemaVersion: 1, records: full }), { mode: 0o600 });
    const notes = hostedLaunchEvictionsPath(path);
    await writeFile(notes, '{"evictions":[', { mode: 0o600 });
    await recordHostedLaunch(path, record(HOSTED_LAUNCH_RECORD_LIMIT));
    // The oldest conversation's record left, which is what a note would have said.
    expect((await written(path)).records).toEqual([
      ...full.slice(1),
      record(HOSTED_LAUNCH_RECORD_LIMIT),
    ]);
    expect(await readFile(notes, "utf8")).toBe('{"evictions":[');
  });

  it("keeps an entry of an unknown shape as it is, in its place and past the bound", async () => {
    const path = await recordsPath();
    const unknown = { ...record(2), access: "review", later: { field: 1 } };
    await writeFile(
      path,
      JSON.stringify({ schemaVersion: 1, records: [record(1), unknown, record(3)] }),
      { mode: 0o600 },
    );
    const at = "2026-12-22T12:00:00.000Z";
    await markHostedWorkspaceRetired(path, record(1).workspaceId, at);
    expect((await written(path)).records).toEqual([
      { ...record(1), retiredAt: at },
      unknown,
      record(3),
    ]);
    for (let index = 4; index < HOSTED_LAUNCH_RECORD_LIMIT + 6; index += 1)
      await recordHostedLaunch(path, record(index));
    const { since, records } = await written(path);
    expect(since).toBeUndefined();
    expect(records).toContainEqual(unknown);
    expect(records).toHaveLength(HOSTED_LAUNCH_RECORD_LIMIT + 1);
  });

  it("keeps a record the bound marked, beside an entry of an unknown shape", async () => {
    const path = await recordsPath();
    const at = "2026-12-22T12:00:00.000Z";
    const lead = { ...record(1), retiredAt: at };
    const member = { ...record(2), room: lead.workspaceId, retiredAt: at };
    const unknown = { ...record(3), access: "review" };
    const others = Array.from({ length: HOSTED_LAUNCH_RECORD_LIMIT - 2 }, (_value, index) =>
      record(index + 10),
    );
    await writeFile(
      path,
      JSON.stringify({ schemaVersion: 1, records: [member, unknown, lead, ...others] }),
      { mode: 0o600 },
    );
    const added = record(1_000);
    await recordHostedLaunch(path, added);
    expect((await written(path)).records).toEqual([
      unknown,
      { ...lead, membersForgotten: true },
      ...others,
      added,
    ]);
  });

  it("refuses with a code, and moves nothing, when the bytes cannot be read at all", async () => {
    const path = await recordsPath();
    await mkdir(path);
    await expect(recordHostedLaunch(path, record(1))).rejects.toMatchObject({
      code: "launch_records_unreadable",
      details: { cause: "EISDIR" },
    });
    expect(await readdir(resolve(path, ".."))).not.toContainEqual(
      expect.stringContaining(".unread-"),
    );
    expect((await stat(path)).isDirectory()).toBe(true);
  });
});

describe("hosted-session adapters", () => {
  it("names the admitted providers when one is unknown", async () => {
    await expect(resolveHostedSessionAdapter("gemini", { PATH: "" })).rejects.toMatchObject({
      code: "provider_unknown",
      details: { providers: ["claude", "codex"] },
    });
  });
});
