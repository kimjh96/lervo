import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
import {
  assignWork,
  dropWork,
  finishWork,
  handWork,
  TURN_PROMISE_REQUIREMENT_ID,
  type OwnerRuleTurnEvidence,
  type WorkAgent,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import {
  runOwnerRuleTurnRejudgeCycle,
  type OwnerRuleTurnResidentAsk,
} from "../src/owner-rule-turn-rejudge-cycle.js";
import { readTurnJudgments, writeTurnJudgments } from "../src/owner-rule-turn-judgments.js";
import { readSendBackRecord } from "../src/owner-rule-send-back-store.js";
import { lastWorkChange, workBroughtSince } from "../src/turn-promise-open-work.js";
import { moveWork } from "../src/work-record-store.js";

const roots: string[] = [];
const opened: ProjectStorage[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((storage) => storage.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ended = new Date("2026-12-06T12:00:00.000Z");
const at = (minutes: number) => new Date(ended.getTime() + minutes * 60_000).toISOString();
const agent = (name: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId: "wsp_room",
});
const [yuna, juno] = [agent("yuna"), agent("juno")];
const id = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;

/** The records an agent was brought since. */
const brought = (...input: Parameters<typeof workBroughtSince>) =>
  workBroughtSince(...input).map(({ itemId }) => itemId);

/** Juno's unchecked turn, ended at `ended`, whose last message promises the merge. */
async function uncheckedTurn(storage: ProjectStorage, session = false) {
  const root = storage.paths.repositoryRoot;
  const path = resolve(root, "session.jsonl");
  const message = { id: "m1", model: "m", content: [{ type: "text", text: "Merging #12." }] };
  await writeFile(path, `${JSON.stringify({ type: "assistant", message })}\n`);
  const now = new Date(at(10));
  await writeTurnJudgments(
    root,
    [
      {
        turnKey: "t1",
        at: ended.toISOString(),
        updatedAt: ended.toISOString(),
        agentId: juno.agentId,
        sessionDigest: "s",
        turnDigest: "d",
        provider: "claude",
        ...(session ? { session: { id: "session-1", conversationId: "wsp_room" } } : {}),
        judge: null,
        status: "unchecked",
        reason: "timeout",
        rules: [],
        violations: [],
        transcript: { path, start: 0, end: (await readFile(path)).length },
      },
    ],
    { now, waitMs: 1_000 },
  );
  return { root, now };
}

/** The resident's judgment of the turn, as `ask` answers. */
const rejudge = (storage: ProjectStorage, now: Date, ask: OwnerRuleTurnResidentAsk) =>
  runOwnerRuleTurnRejudgeCycle(
    {
      storage,
      provider: "claude",
      signal: new AbortController().signal,
      liveWorkPending: async () => false,
      now: () => now,
    },
    { ask, rules: async () => [] },
  );

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-promise-records-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_promise_records1" }));
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion: 22,
  });
  const storage: ProjectStorage = {
    manifest,
    paths,
    writableEventSchemaVersion: 22,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    close: async () => events.close(),
  };
  opened.push(storage);
  return storage;
}

/** Yuna gives Juno a record at `opened`, and Juno and then Yuna close it at `closed`. */
function record(
  storage: ProjectStorage,
  itemId: string,
  title: string,
  opened: string,
  closed: string,
) {
  moveWork(
    storage,
    (ledger) =>
      assignWork(ledger, {
        itemId,
        by: yuna,
        to: juno,
        parentId: null,
        title,
        doneWhen: "Merged",
        after: [],
        now: opened,
      }),
    { now: opened },
  );
  for (const by of [juno, yuna]) {
    const result = { commit: null, branch: null, verdict: null, messageDigest: null };
    moveWork(
      storage,
      (ledger) => finishWork(ledger, { itemId, by, turnItemId: itemId, result, now: closed }),
      { now: closed },
    );
  }
}

/** A judge that holds the last message's promise unless a record it is given is for the merge. */
function judge(seen: OwnerRuleTurnEvidence["openWork"][]): OwnerRuleTurnResidentAsk {
  return async (_entry, { stage, request }) => {
    if (stage !== "judge")
      return {
        status: "answered",
        value: { schemaVersion: 1, promise: true, why: "The merge.", record: null },
      };
    const { openWork } = (request as unknown as { untrustedTurn: OwnerRuleTurnEvidence })
      .untrustedTurn;
    seen.push(openWork);
    const covered = openWork.some((work) => work.title === "Merge #12");
    return {
      status: "answered",
      value: covered
        ? { schemaVersion: 1, kept: [0], notJudgeable: [], violated: [] }
        : {
            schemaVersion: 1,
            kept: [],
            notJudgeable: [],
            violated: [
              { rule: 0, violations: [{ kind: "message", index: 0, quote: "Merging #12." }] },
            ],
          },
    };
  };
}

it("judges a turn the resident reads late against the records open when it ended (ADR-0747)", async () => {
  const storage = await project();
  // Closed before the turn ended, so the turn could not rely on it.
  record(storage, id(1), "Review #11", at(-30), at(-10));
  // Open when the turn ended, and closed before the resident judged it, because the merge was done.
  record(storage, id(2), "Merge #12", at(-20), at(5));
  const { root, now } = await uncheckedTurn(storage);
  const seen: OwnerRuleTurnEvidence["openWork"][] = [];
  const result = await rejudge(storage, now, judge(seen));
  expect(result).toEqual({ status: "judged", turnKey: "t1" });
  expect(seen).toEqual([
    [
      {
        itemId: id(2),
        title: "Merge #12",
        doneWhen: "Merged",
        state: "open when the turn ended",
      },
    ],
  ]);
  expect(
    (await readTurnJudgments(root, now)).find((entry) => entry.turnKey === "t1"),
  ).toMatchObject({
    status: "judged",
    violations: [],
    rules: [{ ruleId: TURN_PROMISE_REQUIREMENT_ID, result: "kept" }],
  });
});

it("keeps with a promise it sends back the records it read, by which a later one is told (ADR-1118)", async () => {
  const storage = await project();
  record(storage, id(1), "Review #11", at(-30), at(-10));
  const { root, now } = await uncheckedTurn(storage, true);
  const through = lastWorkChange(storage)!;
  // A record opened while the judgment runs is not among those it read.
  let opened = false;
  const answer = judge([]);
  await rejudge(storage, now, async (...call) => {
    if (!opened) record(storage, id(2), "Merge #12", at(9), at(9));
    opened = true;
    return answer(...call);
  });
  const sent = await readSendBackRecord(root, {
    provider: "claude",
    providerSessionId: "session-1",
  });
  expect(sent?.sendBacks).toMatchObject([
    {
      ruleId: TURN_PROMISE_REQUIREMENT_ID,
      promise: {
        agentId: juno.agentId,
        endedAt: ended.toISOString(),
        through,
        quotes: ["Merging #12."],
      },
    },
  ]);
  expect(brought(storage, juno.agentId, through)).toEqual([id(2)]);
  expect(brought(storage, juno.agentId, lastWorkChange(storage)!)).toEqual([]);
  expect(brought(storage, "agt_orin", through)).toEqual([]);
});

it("tells a record handed to the agent since, and not one that only moved (ADR-1118)", async () => {
  const storage = await project();
  const terms = { itemId: id(3), by: yuna, title: "Merge #12", doneWhen: "Merged", after: [] };
  const move = (decide: Parameters<typeof moveWork>[1], minutes: number) =>
    expect(moveWork(storage, decide, { now: at(minutes) }).ok).toBe(true);
  move((ledger) => assignWork(ledger, { ...terms, to: juno, now: at(1) }), 1);
  const through = lastWorkChange(storage)!;
  const result = { commit: null, branch: null, verdict: null, messageDigest: null };
  const done = { itemId: id(3), by: juno, turnItemId: id(3), result, now: at(2) };
  move((ledger) => finishWork(ledger, done), 2);
  expect(brought(storage, juno.agentId, through)).toEqual([]);
  const orin = agent("orin");
  move((ledger) => handWork(ledger, { itemId: id(3), by: yuna, to: orin }), 3);
  expect(brought(storage, orin.agentId, through)).toEqual([id(3)]);
});

it("checks a promise with the records of other conversations the judgment did not read (ADR-1118)", async () => {
  const storage = await project();
  const terms = { by: yuna, title: "Merge #12", doneWhen: "Merged", after: [], now: at(-20) };
  const elsewhere = { ...juno, workspaceId: "wsp_elsewhere" };
  moveWork(
    storage,
    (ledger) => assignWork(ledger, { ...terms, itemId: id(4), to: elsewhere, parentId: null }),
    { now: at(-20) },
  );
  const { root, now } = await uncheckedTurn(storage, true);
  const seen: OwnerRuleTurnEvidence["openWork"][] = [];
  const answer = judge(seen);
  const checkedWith: string[][] = [];
  await rejudge(storage, now, async (entry, call) => {
    if (call.stage === "judge") return answer(entry, call);
    const { untrustedOpenWork } = call.request as unknown as {
      untrustedOpenWork: OwnerRuleTurnEvidence["openWork"];
    };
    checkedWith.push(untrustedOpenWork.map(({ itemId }) => itemId));
    return {
      status: "answered",
      value: { schemaVersion: 1, promise: true, why: "The merge.", record: id(4) },
    };
  });
  expect(seen).toEqual([[]]);
  expect(checkedWith).toEqual([[id(4)]]);
  expect(await readTurnJudgments(root, now)).toMatchObject([{ status: "judged", violations: [] }]);
});

it("does not bring a record cancelled since, and brings one finished since (ADR-1118)", async () => {
  const storage = await project();
  const through = lastWorkChange(storage)!;
  record(storage, id(5), "Merge #12", at(1), at(2));
  expect(workBroughtSince(storage, juno.agentId, through)).toMatchObject([
    { itemId: id(5), state: "finished since" },
  ]);
  const terms = { by: yuna, to: juno, title: "Merge #13", doneWhen: "Merged", after: [] };
  const move = (decide: Parameters<typeof moveWork>[1], minutes: number) =>
    expect(moveWork(storage, decide, { now: at(minutes) }).ok).toBe(true);
  move((ledger) => assignWork(ledger, { ...terms, itemId: id(6), now: at(3) }), 3);
  expect(brought(storage, juno.agentId, through)).toEqual([id(5), id(6)]);
  move((ledger) => dropWork(ledger, { itemId: id(6), by: yuna, aside: false }), 4);
  expect(brought(storage, juno.agentId, through)).toEqual([id(5)]);
});
