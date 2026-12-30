import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  assignWork,
  finishWork,
  FRESH,
  handWork,
  LERVO,
  ownerWrote,
  pendingWorkCalls,
  WorkDraft,
  type WorkAgent,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { capturePlanItem, readPlanLedger } from "../src/plan-ledger-store.js";
import { agentOpenWorkRecords } from "../src/turn-promise-open-work.js";
import {
  moveWork,
  readWorkLedger,
  recordWorkCalled,
  WorkLedgerRead,
} from "../src/work-record-store.js";

const roots: string[] = [];
const opened: ProjectStorage[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((storage) => storage.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const now = "2026-12-02T10:00:00.000Z";
const id = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;
const agent = (name: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId: "wsp_room",
});
const [yuna, juno, orin, haru] = [agent("yuna"), agent("juno"), agent("orin"), agent("haru")];

async function open(root: string, writableEventSchemaVersion: 21 | 22 | 24 | 29 | 30 = 22) {
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion,
  });
  const artifacts = await FileSystemCas.open(paths.cas);
  const storage: ProjectStorage = {
    manifest,
    paths,
    writableEventSchemaVersion,
    events,
    artifacts,
    close: async () => {
      events.close();
    },
  };
  opened.push(storage);
  return storage;
}

async function project(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-work-record-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_work_records1" }));
  return root;
}

/** The owner writes to Yuna, and Yuna gives work to Juno. */
function begin(storage: ProjectStorage): string {
  moveWork(
    storage,
    (ledger) =>
      ownerWrote(ledger, {
        agent: yuna,
        itemId: id(1),
        title: "Owner message",
        startsTurn: true,
        now,
      }),
    { now },
  );
  moveWork(
    storage,
    (ledger) =>
      assignWork(ledger, {
        itemId: id(2),
        by: yuna,
        to: juno,
        parentId: id(1),
        title: "Write the store",
        doneWhen: "Its tests pass",
        after: [],
        origin: id(1),
        now,
      }),
    { now },
  );
  return id(2);
}
const done = (itemId: string, by: WorkAgent) => ({
  itemId,
  by,
  turnItemId: itemId,
  result: { commit: null, branch: null, verdict: null, messageDigest: null },
  now,
});

describe("a change of Lervo's own (pli_28645ebe)", () => {
  it("is by Lervo where every reader knows Lervo, and by the owner below schema 24", async () => {
    for (const [schema, kind] of [
      [24, "lervo"],
      [22, "owner"],
    ] as const) {
      const storage = await open(await project(), schema);
      const work = begin(storage);
      const move = moveWork(
        storage,
        (ledger) => {
          const draft = new WorkDraft(ledger, LERVO);
          draft.change(work, "ready", {}, true);
          return draft.move(work);
        },
        { now },
      );
      const authors = move.ok
        ? move.events.flatMap((event) =>
            event.type === "plan.work.changed" ? [event.payload.by] : [],
          )
        : [];
      expect(authors).toEqual([{ kind }]);
      expect(readWorkLedger(storage).causedBy.get(work)).toEqual({ kind });
    }
  });
});

describe("the owner's message a record comes from (ADR-0882)", () => {
  it("is written where every writer knows it, and left out below schema 30", async () => {
    for (const [schema, origin] of [
      [30, id(1)],
      [29, undefined],
    ] as const) {
      const storage = await open(await project(), schema);
      const work = begin(storage);
      const written = readWorkLedger(storage).records;
      expect([written.get(id(1))?.origin, written.get(work)?.origin]).toEqual([origin, origin]);
    }
  });
});

describe("the work record store (ADR-0700)", () => {
  it("decides each move from what another handle already wrote", async () => {
    const root = await project();
    const [first, second] = [await open(root), await open(root)];
    const work = begin(first);
    expect(readWorkLedger(second).records.get(work)!.worker).toEqual(juno);
    moveWork(first, (ledger) => handWork(ledger, { itemId: work, by: juno, to: orin }), { now });
    const late = moveWork(
      second,
      (ledger) => handWork(ledger, { itemId: work, by: juno, to: haru }),
      { now },
    );
    expect(late).toMatchObject({ ok: false, code: "work_not_yours" });
    expect(readWorkLedger(second).records.get(work)!.worker).toEqual(orin);
  });

  it("folds under the write lock only what was written after its read (pli_873e1cb3)", async () => {
    const root = await project();
    const [other, storage] = [await open(root), await open(root)];
    const work = begin(other);
    const { events } = storage;
    const [list, transact] = [events.list.bind(events), events.transact.bind(events)];
    let locked = false;
    let before = 0;
    const underLock: number[] = [];
    events.list = (query) => {
      const page = list(query);
      if (locked) underLock.push(...page.map(({ seq }) => seq));
      return page;
    };
    events.transact = (write) => {
      // Another process hands the work on after this one read the ledger, before it locks.
      before = events.latest()!.seq;
      moveWork(other, (ledger) => handWork(ledger, { itemId: work, by: juno, to: haru }), { now });
      return transact((transaction) => {
        locked = true;
        try {
          return write(transaction);
        } finally {
          locked = false;
        }
      });
    };
    // A new process, which has read nothing yet.
    const move = moveWork(
      storage,
      (ledger) => handWork(ledger, { itemId: work, by: juno, to: orin }),
      { now, read: new WorkLedgerRead() },
    );
    expect(move).toMatchObject({ ok: false, code: "work_not_yours" });
    expect(underLock.length).toBeGreaterThan(0);
    expect(underLock.every((seq) => seq > before)).toBe(true);
  });

  it("opens a new record's plan item without reading the plan under the write lock (pli_d81b4d30)", async () => {
    const root = await project();
    const [other, storage] = [await open(root), await open(root)];
    const source = {
      origin: "agent_command",
      provider: null,
      sessionDigest: null,
      transcriptOffset: null,
    } as const;
    for (const title of ["One", "Two", "Three"])
      capturePlanItem(other, { parentId: null, kind: "plan", title, source });
    const known = capturePlanItem(other, { parentId: null, kind: "plan", title: "Known", source });
    const { events } = storage;
    const [list, transact] = [events.list.bind(events), events.transact.bind(events)];
    let locked = false;
    const underLock: unknown[] = [];
    events.list = (query) => {
      const page = list(query);
      if (locked) underLock.push(...page);
      return page;
    };
    events.transact = (write) =>
      transact((transaction) => {
        locked = true;
        try {
          return write(transaction);
        } finally {
          locked = false;
        }
      });
    const captured = (itemId: string) =>
      list({ types: ["plan.item.captured"], limit: 500 }).filter(
        ({ payload }) => (payload as { itemId: string }).itemId === itemId,
      ).length;
    // Each move is a new process's, which has read nothing yet.
    for (const itemId of [id(1), known.itemId]) {
      const move = moveWork(
        storage,
        (ledger) =>
          assignWork(ledger, {
            itemId,
            by: yuna,
            to: juno,
            parentId: null,
            title: "Known",
            doneWhen: "Its tests pass",
            after: [],
            now,
          }),
        { now, read: new WorkLedgerRead() },
      );
      expect(move.ok).toBe(true);
      // One item for the record, whether the plan held it before or not.
      expect(captured(itemId)).toBe(1);
    }
    expect(underLock).toEqual([]);
  });

  it("writes every event of a move or none", async () => {
    const root = await project();
    const storage = await open(root);
    const work = begin(storage);
    const before = storage.events.latest()!.seq;
    expect(() =>
      moveWork(
        storage,
        (ledger) => {
          const move = finishWork(ledger, done(work, juno));
          if (!move.ok) return move;
          const [event] = move.events as [(typeof move.events)[number]];
          if (event.type !== "plan.work.changed") return move;
          const record = { ...event.payload.record, revision: 3, title: "x".repeat(500) };
          return {
            ...move,
            events: [...move.events, { ...event, payload: { ...event.payload, record } }],
          };
        },
        { now },
      ),
    ).toThrow();
    expect(storage.events.latest()!.seq).toBe(before);
    expect(readWorkLedger(storage).records.get(work)!.result).toBeNull();
  });

  it("closes work without a commit by what really ended it", async () => {
    const root = await project();
    const storage = await open(root);
    const work = begin(storage);
    moveWork(storage, (ledger) => finishWork(ledger, done(work, juno)), { now });
    moveWork(storage, (ledger) => finishWork(ledger, done(id(1), yuna)), { now });
    for (const itemId of [work, id(1)]) {
      const item = readPlanLedger(storage).items.get(itemId)!;
      expect(item.state).toBe("done");
      expect(item.closed!.evidence).toMatchObject([{ kind: "event" }]);
      const evidence = storage.events.get(item.closed!.evidence[0]!.ref)!;
      expect(evidence).toMatchObject({ type: "plan.work.changed" });
      expect(evidence.payload).toMatchObject({ record: { itemId, state: "done" } });
    }
  });

  it("closes a review's plan item once, though its reviewer approves after it closed", async () => {
    const root = await project();
    const storage = await open(root);
    const work = begin(storage);
    const review = id(3);
    const fix = "a".repeat(40);
    const step = (decide: Parameters<typeof moveWork>[1]) =>
      expect(moveWork(storage, decide, { now }).ok).toBe(true);
    step((ledger) =>
      assignWork(ledger, {
        itemId: review,
        by: juno,
        to: orin,
        parentId: work,
        title: "Review the store",
        doneWhen: "It is judged",
        after: [],
        reviews: work,
        now,
      }),
    );
    const said = (verdict: "problem" | "approve" | null, at: string) => ({
      ...done(review, verdict === null ? juno : orin),
      result: { commit: fix, branch: null, verdict, messageDigest: null },
      now: at,
      onMain: true,
    });
    step((ledger) => finishWork(ledger, said("problem", now)));
    step((ledger) => finishWork(ledger, { ...said(null, now), result: done(review, juno).result }));
    const closedBy = readPlanLedger(storage).items.get(review)!.closed!.evidence[0]!.ref;
    step((ledger) => finishWork(ledger, said("approve", "2026-12-02T10:05:00.000Z")));
    expect(readWorkLedger(storage).records.get(review)!.verdicts).toHaveLength(2);
    const closes = storage.events
      .list({ types: ["plan.item.closed"] })
      .filter(({ payload }) => (payload as { itemId: string }).itemId === review);
    expect(closes).toHaveLength(1);
    expect(readPlanLedger(storage).items.get(review)!.closed!.evidence[0]!.ref).toBe(closedBy);
  });

  it("makes a planned item work without capturing it again", async () => {
    const root = await project();
    const storage = await open(root);
    const planned = capturePlanItem(storage, {
      parentId: null,
      kind: "plan",
      title: "Planned before it was work",
      source: {
        origin: "agent_command",
        provider: null,
        sessionDigest: null,
        transcriptOffset: null,
      },
    });
    const assigned = moveWork(
      storage,
      (ledger) =>
        assignWork(ledger, {
          itemId: planned.itemId,
          by: yuna,
          to: juno,
          parentId: null,
          title: "Do the planned item",
          doneWhen: "It is done",
          after: [],
          now,
        }),
      { now },
    );
    expect(assigned.ok).toBe(true);
    const captures = storage.events
      .list({ types: ["plan.item.captured"] })
      .filter(({ payload }) => (payload as { itemId: string }).itemId === planned.itemId);
    expect(captures).toHaveLength(1);
    expect(readPlanLedger(storage).items.get(planned.itemId)!.title).toBe(planned.title);
  });

  it("delivers a call once, across a restart", async () => {
    const root = await project();
    const storage = await open(root);
    const work = begin(storage);
    const [call] = pendingWorkCalls(readWorkLedger(storage), now);
    expect(call).toMatchObject({ itemId: work, revision: 1 });
    const digest = `sha256:${"a".repeat(64)}`;
    recordWorkCalled(storage, call!, { now, providerSessionDigest: digest });
    recordWorkCalled(storage, call!, {
      now: "2026-12-02T10:00:01Z",
      providerSessionDigest: digest,
    });
    const restarted = await open(root);
    expect(pendingWorkCalls(readWorkLedger(restarted), now)).toEqual([]);
    expect(restarted.events.list({ types: ["plan.work.called"] })).toHaveLength(2);
  });

  it("writes nothing while the repository still writes 21", async () => {
    const root = await project();
    const storage = await open(root, 21);
    expect(() => begin(storage)).toThrow(/schema 22/u);
    expect(storage.events.list({ types: ["plan.work.changed"] })).toEqual([]);
  });
});

/**
 * Processes that hand one record on at once, each killed at some point. Whatever they did, the
 * record has one worker, and no event of a move is there without the others.
 */
describe("processes that write at once and are killed (ADR-0700)", () => {
  const hooks = fileURLToPath(
    new URL("../../event-store-sqlite/test/support/register-workspace-source.mjs", import.meta.url),
  );
  const SCRIPT = `
    const [root, seed] = process.argv.slice(1);
    const { SQLiteEventStore } = await import("@lervo/event-store-sqlite");
    const { resolveProjectPaths, loadProjectManifest } = await import("@lervo/project");
    const { handWork } = await import("@lervo/repository-knowledge");
    const { moveWork, readWorkLedger } = await import("@lervo/repository-knowledge-runtime");
    const manifest = await loadProjectManifest(root);
    const events = await SQLiteEventStore.open({
      path: resolveProjectPaths(root).eventDatabase,
      projectId: manifest.projectId,
      writableEventSchemaVersion: 22,
    });
    const storage = { manifest, writableEventSchemaVersion: 22, events };
    const names = ["juno", "orin", "haru"];
    process.stdout.write("ready\\n");
    for (let turn = 0; ; turn += 1) {
      const record = readWorkLedger(storage).records.get("${id(2)}");
      const to = { kind: "agent", agentId: "agt_" + names[(turn + Number(seed)) % 3], workspaceId: "wsp_room" };
      moveWork(storage, (ledger) =>
        handWork(ledger, { itemId: record.itemId, by: record.worker, to, changedFiles: true }),
        { now: new Date().toISOString() });
    }
  `;

  it("leaves one worker and no half move", async () => {
    const root = await project();
    begin(await open(root));
    const children = [1, 2].map((seed) =>
      spawn(
        process.execPath,
        [
          "--no-warnings",
          "--import",
          pathToFileURL(hooks).href,
          "--input-type=module",
          "-e",
          SCRIPT,
          root,
          String(seed),
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
      ),
    );
    const ended = children.map(
      (child) =>
        new Promise<NodeJS.Signals | null>((settle) =>
          child.on("exit", (_, signal) => settle(signal)),
        ),
    );
    await Promise.all(
      children.map((child, at) =>
        Promise.race([
          new Promise<void>((settle) => child.stdout.once("data", () => settle())),
          ended[at]!.then(() => Promise.reject(new Error("a process ended before it started"))),
        ]),
      ),
    );
    await new Promise((settle) => setTimeout(settle, 1_500));
    for (const child of children) child.kill("SIGKILL");
    expect(await Promise.all(ended)).toEqual(["SIGKILL", "SIGKILL"]);
    const storage = await open(root);
    expect(storage.events.verifyIntegrity().valid).toBe(true);
    const changes: { itemId: string; revision: number }[] = [];
    for (let afterSeq = 0, full = true; full;) {
      const page = storage.events.list({ afterSeq, limit: 500, types: ["plan.work.changed"] });
      for (const { payload } of page) changes.push(payload.record as (typeof changes)[number]);
      full = page.length === 500;
      afterSeq = page.at(-1)?.seq ?? afterSeq;
    }
    while (changes[0]!.itemId !== id(2)) changes.shift();
    expect(changes.length).toBeGreaterThan(20);
    expect(changes.map(({ revision }) => revision)).toEqual(changes.map((_, at) => at + 1));
    const record = readWorkLedger(storage).records.get(id(2))!;
    expect(record.revision).toBe(changes.length);
    expect(record.with).toEqual(record.worker);
  }, 60_000);
});

describe("the open records a turn's promises are judged against (ADR-0747)", () => {
  /** What is read for a turn of `agent` that ended at `endedAt`, in no known conversation. */
  let storage: Awaited<ReturnType<typeof open>>;
  const openWork = (agent: { agentId: string }, endedAt: string) =>
    agentOpenWorkRecords(storage, agent.agentId, endedAt, null)?.openWork ?? null;

  /** Yuna's record of the owner's message, as another agent's turn is given it. */
  const OWNERS_MESSAGE = expect.objectContaining({
    itemId: id(1),
    others: true,
    elsewhere: true,
    state: `held by ${yuna.agentId}`,
  });

  it("reads every record the agent holds or gave out that was open when its turn ended", async () => {
    const root = await project();
    storage = await open(root);
    const work = begin(storage);
    expect(openWork(juno, now)).toEqual([
      {
        itemId: work,
        title: "Write the store",
        doneWhen: "Its tests pass",
        state: "yours",
        changedAt: now,
      },
      OWNERS_MESSAGE,
    ]);
    expect(openWork(yuna, now)).toContainEqual({
      itemId: work,
      title: "Write the store",
      doneWhen: "Its tests pass",
      state: `given to ${juno.agentId}`,
      changedAt: now,
    });
    // Orin has neither, so both are read as other agents', for a message of its that names one.
    expect(openWork(orin, now)).toMatchObject([
      { others: true, elsewhere: true },
      { itemId: work, state: `held by ${juno.agentId}`, others: true, elsewhere: true },
    ]);
    // Juno's result goes back to Yuna, and the record stays open until she takes it.
    moveWork(storage, (ledger) => finishWork(ledger, done(work, juno)), { now });
    expect(openWork(juno, now)?.[0]).toMatchObject({ itemId: work, state: `with ${yuna.agentId}` });
    expect(openWork(orin, now)?.[1]).toMatchObject({
      state: `held by ${juno.agentId}, with ${yuna.agentId}`,
    });
    const later = "2026-12-02T10:05:00.000Z";
    moveWork(storage, (ledger) => finishWork(ledger, { ...done(work, yuna), now: later }), {
      now: later,
    });
    // A turn that ended before the record closed is still judged with it; one after, without it.
    expect(openWork(juno, now)).toEqual([
      {
        itemId: work,
        title: "Write the store",
        doneWhen: "Its tests pass",
        state: "open when the turn ended",
        changedAt: later,
      },
      OWNERS_MESSAGE,
    ]);
    expect(openWork(yuna, now)).toContainEqual(
      expect.objectContaining({ itemId: work, state: "open when the turn ended" }),
    );
    expect(openWork(juno, later)).toEqual([OWNERS_MESSAGE]);
  });

  it("says a record whose result waits for Lervo is with Lervo", async () => {
    storage = await open(await project());
    const itemId = id(9);
    moveWork(
      storage,
      (ledger) => {
        const draft = new WorkDraft(ledger, LERVO);
        draft.create({
          ...FRESH,
          itemId,
          title: "Fix the way out that let memory grow",
          doneWhen: "The next week does not grow",
          requester: LERVO,
          worker: juno,
          with: juno,
          parentId: null,
          after: [],
          state: "open",
          result: null,
          question: false,
          urgent: false,
          stopped: null,
          reviews: null,
          verdicts: [],
          createdAt: now,
        });
        return draft.move(itemId);
      },
      { now },
    );
    expect(openWork(juno, now)).toMatchObject([{ itemId, state: "yours" }]);
    moveWork(storage, (ledger) => finishWork(ledger, done(itemId, juno)), { now });
    expect(openWork(juno, now)).toMatchObject([{ itemId, state: "with Lervo" }]);
  });

  it("reads none where the repository keeps no work records yet", async () => {
    storage = await open(await project(), 21);
    expect(openWork(juno, now)).toBeNull();
  });
});
