import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import { pendingWorkCalls } from "@lervo/repository-knowledge";
import {
  oldOwedAnswers,
  readWorkLedger,
  readOldCommitments,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import type { HostedLaunchRecord } from "../src/hosted-launch-records.js";
import type { OldRoom } from "../src/old-room.js";
import { moveHostRecords, type WorkMovePorts } from "../src/work-move.js";
import {
  readWorkMoveState,
  recordWorkMoveState,
  workMoveAttentionItems,
} from "../src/work-move-state.js";
import { WorkRoom } from "../src/work-room.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function directory(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-work-move-"));
  roots.push(root);
  return root;
}

const now = "2026-12-02T12:00:00.000Z";
const id = (prefix: string, letter: string) => `${prefix}_${letter.repeat(24)}`;
const [lead, worker] = [id("agt", "a"), id("agt", "b")];
const conversation = id("wsp", "1");
const launch = (fields: Partial<HostedLaunchRecord>): HostedLaunchRecord =>
  ({
    workspaceId: conversation,
    sessionId: "s1",
    projectId: "prj_project_one",
    agentId: lead,
    ...fields,
  }) as HostedLaunchRecord;
const owed = { workspaceId: conversation, agentId: worker, waiting: lead, atMs: 1 };
const found = (fields: Partial<OldRoom> = {}, unreadable = false) => ({
  room: { owed: [], malformed: [], held: [], counted: [], ...fields },
  unreadable,
});

async function repository(projectId: string) {
  const root = await directory();
  await applyInitPlan(await createInitPlan({ root, projectId }));
  return root;
}
async function open(root: string, schema = 22): Promise<ProjectStorage> {
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion: schema as 22,
  });
  return {
    manifest,
    paths,
    writableEventSchemaVersion: schema,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    close: async () => void events.close(),
  } as ProjectStorage;
}

function ports(
  repositories: Record<string, string>,
  fields: Partial<WorkMovePorts> = {},
): WorkMovePorts {
  return {
    repositories: async () =>
      Object.entries(repositories).map(([projectId, repositoryRoot]) => ({
        projectId,
        repositoryRoot,
      })),
    launches: async () => [
      launch({}),
      launch({ workspaceId: id("wsp", "2"), room: conversation, agentId: worker }),
    ],
    room: async () => found({ owed: [owed] }),
    keep: async () => 0,
    commitments: async () => oldOwedAnswers([]),
    names: async () => new Map([[lead, "Juno"]]),
    open: (root) => open(root),
    now: () => now,
    ...fields,
  };
}

async function records(root: string) {
  const storage = await open(root);
  try {
    const ledger = readWorkLedger(storage);
    return { items: [...ledger.records.values()], calls: pendingWorkCalls(ledger, now) };
  } finally {
    await storage.close();
  }
}

describe("moving a host's old records at start (ADR-0700)", () => {
  it("moves each project's own records, calls nobody, and moves nothing twice", async () => {
    const [one, two] = [await repository("prj_project_one"), await repository("prj_project_two")];
    const host = ports({ prj_project_one: one, prj_project_two: two });
    expect(await moveHostRecords(host)).toEqual({ moved: 1, unmoved: [] });
    const { items, calls } = await records(one);
    expect(items).toMatchObject([
      { title: "Answer Juno", worker: { agentId: worker, workspaceId: conversation } },
    ]);
    expect(calls).toEqual([]);
    expect((await records(two)).items).toEqual([]);
    expect(await moveHostRecords(host)).toEqual({ moved: 0, unmoved: [] });
    expect((await records(one)).items).toHaveLength(1);
  });

  it("lets deliveries go once new repositories moved, before it looks at the others again", async () => {
    const [one, two] = [await repository("prj_project_one"), await repository("prj_project_two")];
    await moveHostRecords(ports({ prj_project_one: one }));
    const order: string[] = [];
    const late = { ...owed, agentId: id("agt", "c"), atMs: 2 };
    const host = ports(
      { prj_project_one: one, prj_project_two: two },
      {
        commitments: async (root) => (
          order.push(root === one ? "again" : "first"),
          oldOwedAnswers(root === one ? [late] : [])
        ),
      },
    );
    const outcome = await moveHostRecords(host, () => order.push("deliver"));
    expect(order.filter((step, at) => step !== order[at - 1])).toEqual([
      "first",
      "deliver",
      "again",
    ]);
    // What an old process wrote since is still moved.
    expect(outcome).toEqual({ moved: 1, unmoved: [] });
    expect((await records(one)).items).toHaveLength(2);
  });

  it("holds deliveries for answers an earlier start could not read", async () => {
    const root = await repository("prj_project_one");
    await moveHostRecords(
      ports(
        { prj_project_one: root },
        { room: async () => Promise.reject(new Error("unreadable")) },
      ),
    );
    let atDelivery: ReturnType<typeof records> | undefined;
    const outcome = await moveHostRecords(ports({ prj_project_one: root }), () => {
      atDelivery = records(root);
    });
    expect(outcome).toEqual({ moved: 1, unmoved: [] });
    expect((await atDelivery!).items).toHaveLength(1);
  });

  it("says that a repository that moved before could not be looked at again", async () => {
    const root = await repository("prj_project_one");
    const host = ports({ prj_project_one: root });
    await moveHostRecords(host);
    const damaged = { commitments: async () => Promise.reject(new Error("damaged")) };
    expect(await moveHostRecords({ ...host, ...damaged })).toEqual({
      moved: 0,
      unmoved: [{ repositoryRoot: root, code: "work_move_failed", waiting: null }],
    });
  });

  it("goes on where a start was cut off", async () => {
    const root = await repository("prj_project_one");
    const cut = ports(
      { prj_project_one: root },
      {
        open: async (at) => {
          const storage = await open(at);
          const { events } = storage;
          return {
            ...storage,
            events: new Proxy(events, {
              get: (target, name) =>
                name === "transact"
                  ? (work: Parameters<typeof events.transact>[0]) =>
                      events.transact((transaction) => {
                        work(transaction);
                        throw new Error("killed");
                      })
                  : Reflect.get(target, name, target),
            }),
          };
        },
      },
    );
    expect(await moveHostRecords(cut)).toEqual({
      moved: 0,
      unmoved: [{ repositoryRoot: root, code: "work_move_failed", waiting: null }],
    });
    expect((await records(root)).items).toEqual([]);
    expect(await moveHostRecords(ports({ prj_project_one: root }))).toEqual({
      moved: 1,
      unmoved: [],
    });
  });

  it("moves although the agents' names cannot be read", async () => {
    const root = await repository("prj_project_one");
    const nameless = ports(
      { prj_project_one: root },
      { names: async () => Promise.reject(new Error("unreadable")) },
    );
    expect(await moveHostRecords(nameless)).toEqual({ moved: 1, unmoved: [] });
    expect((await records(root)).items).toMatchObject([{ title: `Answer ${lead}` }]);
    expect(await moveHostRecords(ports({ prj_project_one: root }))).toEqual({
      moved: 0,
      unmoved: [],
    });
  });

  it("says what has not moved, and one repository that fails stops no other", async () => {
    const [one, two] = [await repository("prj_project_one"), await repository("prj_project_two")];
    const outcome = await moveHostRecords(
      ports(
        { prj_project_two: two, prj_project_one: one },
        {
          commitments: async (root) => {
            if (root === two) throw new Error("unreadable");
            return oldOwedAnswers([]);
          },
          room: async () =>
            found({ owed: [owed, { ...owed, workspaceId: "wsp_gone" }], malformed: [] }),
        },
      ),
    );
    expect(outcome.moved).toBe(1);
    expect(outcome.unmoved).toEqual([
      { repositoryRoot: null, code: "old_conversation_unknown", waiting: 1 },
      { repositoryRoot: two, code: "work_move_failed", waiting: null },
    ]);
  });

  it("waits for a repository's upgrade, and says so only when something waits", async () => {
    const root = await repository("prj_project_one");
    const old = { open: (at: string) => open(at, 21) };
    expect((await moveHostRecords(ports({ prj_project_one: root }, old))).unmoved).toEqual([
      { repositoryRoot: root, code: "work_records_inactive", waiting: 1 },
    ]);
    const empty = await moveHostRecords(
      ports({ prj_project_one: root }, { ...old, room: async () => found() }),
    );
    expect(empty.unmoved).toEqual([]);
  });

  it("moves commitments although the room's state or the messages cannot be read or kept", async () => {
    const root = await repository("prj_project_one");
    let read = 0;
    const broken = await moveHostRecords(
      ports(
        { prj_project_one: root },
        {
          room: async () => Promise.reject(new Error("damaged")),
          commitments: async (at) => {
            read += 1;
            const storage = await open(at);
            try {
              return await readOldCommitments(storage);
            } finally {
              await storage.close();
            }
          },
        },
      ),
    );
    expect(read).toBeGreaterThan(0);
    expect(broken.unmoved.map(({ code }) => code)).toEqual(["old_room_unreadable"]);
    const unkept = await moveHostRecords(
      ports({ prj_project_one: root }, { keep: async () => Promise.reject(new Error("full")) }),
    );
    expect(unkept).toMatchObject({ moved: 1, unmoved: [{ code: "old_messages_unkept" }] });
  });

  it("moves what the readable copies hold, and says that one cannot be read", async () => {
    const root = await repository("prj_project_one");
    const host = ports(
      { prj_project_one: root },
      { room: async () => found({ owed: [owed] }, true) },
    );
    expect(await moveHostRecords(host)).toMatchObject({
      moved: 1,
      unmoved: [{ code: "old_room_unreadable" }],
    });
  });

  it("moves nothing to a wrong lead when no launch record can be read", async () => {
    const root = await repository("prj_project_one");
    const outcome = await moveHostRecords(
      ports(
        { prj_project_one: root },
        { launches: async () => Promise.reject(new Error("damaged")) },
      ),
    );
    expect(outcome.unmoved).toEqual([
      { repositoryRoot: null, code: "launch_records_unreadable", waiting: null },
    ]);
    expect((await records(root)).items).toEqual([]);
  });

  it("lists what has not moved since it first failed, and stops when it moved", async () => {
    const path = resolve(await directory(), "work-move.json");
    const failed = { repositoryRoot: "/r", code: "work_move_failed", waiting: null } as const;
    await recordWorkMoveState(path, [failed], now);
    await recordWorkMoveState(path, [failed], "2026-12-03T00:00:00.000Z");
    const state = await readWorkMoveState(path);
    expect(workMoveAttentionItems(state, "/r")).toMatchObject([
      { kind: "work_records_unmoved", code: "work_move_failed", since: now },
    ]);
    expect(workMoveAttentionItems(state, "/other")).toEqual([]);
    await recordWorkMoveState(path, [], now);
    expect(workMoveAttentionItems(await readWorkMoveState(path), "/r")).toEqual([]);
    await writeFile(path, "{");
    // What cannot be read never shows as nothing left to move.
    expect(workMoveAttentionItems(await readWorkMoveState(path), "/r")).toMatchObject([
      { code: "work_move_unreadable", waiting: null },
    ]);
  });

  it("gives nothing out before the move ended, and then in the order it came", async () => {
    const order: string[] = [];
    let end = () => {};
    const room = new WorkRoom({
      roots: async () => (order.push("due"), []),
      now: () => new Date(0).toISOString(),
      handsOut: () => true,
    } as never);
    const moved = room.first(
      () =>
        new Promise<void>((settle) => {
          end = () => (order.push("moved"), settle());
        }),
    );
    const due = room.due();
    await new Promise((settle) => setTimeout(settle, 20));
    expect(order).toEqual([]);
    end();
    await Promise.all([moved, due]);
    expect(order).toEqual(["moved", "due"]);
  });
});
