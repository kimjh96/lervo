import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { readPrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchEvictionsPath } from "../src/hosted-launch-evictions.js";
import {
  HOSTED_LAUNCH_FILE_BYTES,
  HOSTED_LAUNCH_RECORD_LIMIT,
  type HostedLaunchRecord,
  latestHostedLaunch,
  latestHostedLaunchOfAgent,
  markHostedWorkspaceRetired,
  readHostedLaunchRecords,
  readContinuedSessions,
  recordHostedLaunch,
} from "../src/hosted-launch-records.js";
import {
  agentSessionRecords,
  roomSessionRecords,
  roomSessionsByAgent,
  memberWorkspacesOf,
  membersForgotten,
  conversationsLedBy,
} from "../src/hosted-launch-conversations.js";
import { SET_ASIDE_FILE_LIMIT, setAsideFiles, unreadFile } from "../src/hosted-launch-set-aside.js";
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

  it("names each continued session's successor, the one recorded last where two continue it", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-hosted-lineage-"));
    roots.push(root);
    const path = resolve(root, "hosted-launches.json");
    expect(await readContinuedSessions(path)).toEqual(new Map());
    const own = (index: number, sessionId: string, continues?: string) => ({
      ...record(index, `wsp_${"8".repeat(24)}`),
      sessionId,
      agentId: "agt_mira",
      ...(continues === undefined ? {} : { continues }),
    });
    await recordHostedLaunch(path, own(1, "first"));
    await recordHostedLaunch(path, own(2, "second", "first"));
    // The second session's later launch no longer names what it continued; the mark stays.
    await recordHostedLaunch(path, own(3, "second"));
    await recordHostedLaunch(path, own(4, "third", "second"));
    expect(await readContinuedSessions(path)).toEqual(
      new Map([
        ["first", "second"],
        ["second", "third"],
      ]),
    );
    await recordHostedLaunch(path, own(5, "fork", "second"));
    expect((await readContinuedSessions(path)).get("second")).toBe("fork");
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

describe("the records of a file that does not read as a whole", () => {
  const lead = record(1);
  const member = { ...record(2), room: lead.workspaceId };
  const tornFile = async (records: readonly unknown[], damage: (text: string) => string) => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-hosted-torn-"));
    roots.push(root);
    const path = resolve(root, "hosted-launches.json");
    const text = `${JSON.stringify({ schemaVersion: 1, records }, null, 2)}\n`;
    await writeFile(path, damage(text), { mode: 0o600 });
    return path;
  };
  const cutLast = (text: string) => text.slice(0, text.lastIndexOf('"preparedAt"'));
  const sessions = async (path: string) =>
    (await readHostedLaunchRecords(path)).map(({ sessionId }) => sessionId);

  it.each([
    ["cut short", cutLast, ["session-1", "session-2"]],
    [
      "damaged in the middle, a quote lost",
      (text: string) => text.replace('"session-2"', '"session-2'),
      ["session-1", "session-3"],
    ],
    [
      "past the size a reader takes",
      (text: string) => text + " ".repeat(HOSTED_LAUNCH_FILE_BYTES),
      ["session-1", "session-2", "session-3"],
    ],
  ])("stay listed before and after the next write when it is %s", async (_how, damage, whole) => {
    const path = await tornFile([lead, member, record(3)], damage);
    expect(await sessions(path)).toEqual(whole);
    await recordHostedLaunch(path, record(4));
    expect(await sessions(path)).toEqual([...whole, "session-4"]);
    expect(await setAsideFiles(path)).toHaveLength(1);
  });

  it("say that their conversation may have had other members, and later ones do not", async () => {
    const path = await tornFile([lead, member, record(3)], cutLast);
    expect(await membersForgotten(path, lead.workspaceId)).toBe(true);
    await recordHostedLaunch(path, record(4));
    await recordHostedLaunch(path, { ...record(5), room: lead.workspaceId });
    expect(await membersForgotten(path, lead.workspaceId)).toBe(true);
    expect(await membersForgotten(path, record(4).workspaceId)).toBe(false);
  });

  it("come back from a full file", async () => {
    const full = Array.from({ length: HOSTED_LAUNCH_RECORD_LIMIT }, (_value, index) =>
      record(index),
    );
    const path = await tornFile(full, cutLast);
    expect(await sessions(path)).toHaveLength(HOSTED_LAUNCH_RECORD_LIMIT - 1);
  });

  it("leave out one joined from the front of a record and the back of another", async () => {
    const ended = { ...record(2), retiredAt: "2026-12-01" };
    const path = await tornFile([lead, ended, record(3), record(5)], (text) => {
      const front = text.indexOf('"argumentDigest"');
      return cutLast(text.slice(0, front) + text.slice(text.indexOf('"provider"', front)));
    });
    expect(await sessions(path)).toEqual(["session-3"]);
    await recordHostedLaunch(path, record(4));
    expect(await sessions(path)).toEqual(["session-3", "session-4"]);
  });

  describe("leave out one that lost the line opening its nested object", () => {
    const base = { commit: "c", source: "local" as const, upstream: null, notice: null };
    const loseOpening = (text: string) => text.replace(/ *"base": \{\n/u, "");

    it.each([
      ["a member's, which would read as a conversation", { room: lead.workspaceId }],
      ["a removed one, which would read as open", { retiredAt: "2026-12-01" }],
      ["one whose nested object is its last field", {}],
    ])("%s", async (_which, later) => {
      const damaged = { ...record(2), base, ...later };
      const path = await tornFile([lead, damaged, { ...record(3), base }], loseOpening);
      expect(await sessions(path)).toEqual(["session-1", "session-3"]);
      await recordHostedLaunch(path, record(4));
      expect(await sessions(path)).toEqual(["session-1", "session-3", "session-4"]);
    });
  });

  it("leave out one that begins inside another's nested object", async () => {
    const based = { ...lead, base: { commit: "c", source: "local", upstream: null, notice: null } };
    const path = await tornFile([based, record(2), record(3)], (text) => {
      const inside = text.indexOf("{", text.indexOf('"base"')) + 1;
      return text.slice(0, inside) + text.slice(text.indexOf("{", inside) + 1);
    });
    expect(await sessions(path)).toEqual(["session-3"]);
  });

  it("keep one whose nested object and strings hold colons", async () => {
    const based = {
      ...lead,
      branch: "lervo/a: b",
      terminalHooks: { events: ["Stop: {x}"], via: "cli" as const },
    };
    const path = await tornFile([based, record(2)], cutLast);
    expect(await sessions(path)).toEqual(["session-1"]);
  });

  it("list a continued session again when the session that took its place is lost", async () => {
    const own = (index: number, extra: Partial<HostedLaunchRecord> = {}) => ({
      ...record(index, lead.workspaceId),
      agentId: "agt_sena",
      ...extra,
    });
    const path = await tornFile([own(1, { continuedBy: "session-2" }), own(2)], cutLast);
    expect(await sessions(path)).toEqual(["session-1"]);
    await recordHostedLaunch(path, record(4));
    expect(await sessions(path)).toEqual(["session-1", "session-4"]);
  });

  it("keep a continued session hidden only while a later session of the agent there came back", async () => {
    const own = (index: number, extra: Partial<HostedLaunchRecord> = {}) => ({
      ...record(index, lead.workspaceId),
      agentId: "agt_sena",
      ...extra,
    });
    const chain = [
      own(1, { continuedBy: "session-2" }),
      own(2, { continuedBy: "session-3" }),
      own(3),
    ];
    const last = await tornFile([...chain, record(4)], cutLast);
    expect(await sessions(last)).toEqual(["session-3"]);
    const middle = await tornFile([...chain, record(4)], (text) =>
      text.replace('"session-2",\n      "provider"', '"session-2,\n      "provider"'),
    );
    expect(await sessions(middle)).toEqual(["session-3", "session-4"]);
    // An earlier session of the agent took no one's place either.
    const earlier = await tornFile([own(1), own(2, { continuedBy: "session-3" }), own(3)], cutLast);
    expect(await sessions(earlier)).toEqual(["session-1", "session-2"]);
    // Another agent's later session in the workspace takes no one's place.
    const other = await tornFile(
      [own(1, { continuedBy: "session-2" }), own(3, { agentId: "agt_mira" }), own(2)],
      cutLast,
    );
    expect(await sessions(other)).toEqual(["session-1", "session-3"]);
  });

  it.each([
    ["with other access", { access: "read" as const }],
    ["in another room", { room: "wsp_other" }],
  ])("list a continued session again when only a session %s came back", async (_how, extra) => {
    const own = (index: number, more: Partial<HostedLaunchRecord> = {}) => ({
      ...record(index, lead.workspaceId),
      agentId: "agt_sena",
      ...more,
    });
    const path = await tornFile(
      [own(1, { continuedBy: "session-2" }), own(3, extra), own(2)],
      cutLast,
    );
    expect(await sessions(path)).toEqual(["session-1", "session-3"]);
  });

  it("are in both places until the write replaces them, so a process may end in between", async () => {
    const path = await tornFile([lead, member], cutLast);
    const torn = await readFile(path, "utf8");
    await (await unreadFile(path)).setAside();
    expect(await readFile(path, "utf8")).toBe(torn);
    const [kept] = await setAsideFiles(path);
    expect(await readFile(kept!.path, "utf8")).toBe(torn);
  });

  it("leave at most the bound of kept files, the oldest going first", async () => {
    const path = await tornFile([lead], cutLast);
    await recordHostedLaunch(path, record(2));
    const [first] = await setAsideFiles(path);
    for (let index = 0; index < SET_ASIDE_FILE_LIMIT; index += 1) {
      await writeFile(path, `{"torn":${index}`);
      await recordHostedLaunch(path, record(3));
    }
    const kept = await setAsideFiles(path);
    expect(kept).toHaveLength(SET_ASIDE_FILE_LIMIT);
    expect(kept.map((file) => file.path)).not.toContain(first!.path);
    expect(await readFile(kept.at(-1)!.path, "utf8")).toBe(`{"torn":${SET_ASIDE_FILE_LIMIT - 1}`);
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
