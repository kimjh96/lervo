import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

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
  LERVO,
  retireParty,
  WorkDraft,
  type WorkAgent,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  AGENT_MEMORY_WAY_OUT_PATHS,
  growthWorkTitle,
  moveGrowthWork,
} from "../src/agent-memory-growth-work.js";
import { readPlanLedger } from "../src/plan-ledger-store.js";
import { moveWork, readWorkLedger } from "../src/work-record-store.js";

// ADR-0726 decision 4 as amended (pli_3a8cf156): growth opens one work record with Lervo as
// requester, keeps it while memory grows, and closes it once a week does not grow.

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const grown = `agt_${"a".repeat(24)}`;
const other = `agt_${"c".repeat(24)}`;
const maintainer: WorkAgent = {
  kind: "agent",
  agentId: `agt_${"d".repeat(24)}`,
  workspaceId: `wsp_${"e".repeat(24)}`,
};
const fixId = `pli_${"f".repeat(24)}`;

function run(root: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

async function project(writableEventSchemaVersion: 22 | 23 | 24 = 24): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-growth-work-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_growth_work1" }));
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion,
  });
  opened.push(events);
  run(root, "init", "--quiet", "--initial-branch=main");
  run(root, "config", "user.email", "test@example.invalid");
  run(root, "config", "user.name", "Test");
  run(root, "commit", "--quiet", "--allow-empty", "--message", "start");
  return {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion,
    close: async () => {},
  };
}

/** A commit on main that changes a way out. */
async function wayOutCommit(storage: ProjectStorage, by: WorkAgent): Promise<string> {
  const root = storage.paths.repositoryRoot;
  const file = resolve(root, AGENT_MEMORY_WAY_OUT_PATHS[4]);
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `// ${by.agentId}\n`);
  run(root, "add", ".");
  run(root, "commit", "--quiet", "--message", "fix a way out");
  return run(root, "rev-parse", "HEAD");
}

/** A way-out commit, and the maintainer's finished work that names it. */
async function maintained(storage: ProjectStorage, worker = maintainer): Promise<string> {
  const commit = await wayOutCommit(storage, worker);
  const now = "2026-11-20T10:00:00.000Z";
  const at = { now };
  const itemId = `pli_${commit.slice(0, 24)}`;
  for (const decide of [
    (ledger: Parameters<typeof assignWork>[0]) =>
      assignWork(ledger, {
        itemId,
        by: worker,
        to: worker,
        title: "Fix retirement",
        doneWhen: "Merged",
        after: [],
        now,
      }),
    (ledger: Parameters<typeof assignWork>[0]) =>
      finishWork(ledger, {
        itemId,
        by: worker,
        turnItemId: itemId,
        result: { commit, branch: null, verdict: null, messageDigest: null },
        now,
      }),
  ])
    expect(moveWork(storage, decide, at).ok).toBe(true);
  return commit;
}

/** A finished record as the ledger keeps it: its own work, or a review of another record. */
function finished(
  storage: ProjectStorage,
  input: { itemId: string; worker: WorkAgent; commit: string; reviews: string | null },
): void {
  const now = "2026-11-26T10:00:00.000Z";
  const move = moveWork(
    storage,
    (ledger) => {
      const draft = new WorkDraft(ledger, input.worker);
      draft.create({
        ...FRESH,
        itemId: input.itemId,
        title: input.reviews === null ? "Own work" : "Review",
        doneWhen: "Approved",
        requester: input.worker,
        worker: input.worker,
        with: input.worker,
        parentId: null,
        after: [],
        state: "done",
        result: {
          commit: input.commit,
          branch: null,
          verdict: input.reviews === null ? null : "approve",
          messageDigest: null,
        },
        question: false,
        urgent: false,
        stopped: null,
        reviews: input.reviews,
        verdicts: [],
        createdAt: now,
      });
      return draft.move(input.itemId);
    },
    { now },
  );
  expect(move.ok).toBe(true);
}

const step = (
  storage: ProjectStorage,
  day: string,
  growing: readonly string[],
  level: readonly string[] = [],
) =>
  moveGrowthWork({
    storage,
    root: storage.paths.repositoryRoot,
    week: day,
    growing,
    level,
    now: new Date(`${day}T12:00:00Z`),
  });

const lervoRecords = (storage: ProjectStorage) =>
  [...readWorkLedger(storage).records.values()].filter(
    (record) => record.requester.kind === "lervo",
  );

describe("growth work with Lervo as requester (ADR-0726 decision 4)", () => {
  it("opens one record for a growing agent, keeps it while it grows, and closes it once a week does not", async () => {
    const storage = await project();
    await maintained(storage);
    const first = await step(storage, "2026-11-30", [grown]);
    expect(first[grown]).toMatchObject({ status: "opened" });
    const itemId = (first[grown] as { itemId: string }).itemId;
    expect(readWorkLedger(storage).records.get(itemId)).toMatchObject({
      state: "open",
      requester: LERVO,
      worker: maintainer,
      with: maintainer,
      title: growthWorkTitle(grown),
      parentId: null,
    });
    // It is a plan item too, open with its record.
    expect(readPlanLedger(storage).items.get(itemId)).toMatchObject({ state: "in_progress" });
    // Checked again the same week and the next, while it still grows: the same record, no other.
    expect(await step(storage, "2026-11-30", [grown])).toEqual({
      [grown]: { status: "open", itemId },
    });
    expect(await step(storage, "2026-12-07", [grown])).toEqual({
      [grown]: { status: "open", itemId },
    });
    // The maintainer gives its result; it waits for Lervo, and growth still opens no second record.
    const done = moveWork(
      storage,
      (ledger) =>
        finishWork(ledger, {
          itemId,
          by: maintainer,
          turnItemId: itemId,
          result: { commit: null, branch: null, verdict: null, messageDigest: null },
          now: "2026-12-08T10:00:00.000Z",
        }),
      { now: "2026-12-08T10:00:00.000Z" },
    );
    expect(done.ok).toBe(true);
    expect(readWorkLedger(storage).records.get(itemId)).toMatchObject({
      state: "open",
      with: LERVO,
    });
    expect(await step(storage, "2026-12-07", [grown])).toEqual({
      [grown]: { status: "open", itemId },
    });
    expect(lervoRecords(storage)).toHaveLength(1);
    // A level agent with no record closes nothing; the grown agent's first level week closes it.
    expect(await step(storage, "2026-12-14", [], [other])).toEqual({});
    expect(await step(storage, "2026-12-14", [], [grown])).toEqual({
      [grown]: { status: "closed", itemId },
    });
    expect(readWorkLedger(storage).records.get(itemId)).toMatchObject({ state: "done" });
    expect(readPlanLedger(storage).items.get(itemId)).toMatchObject({ state: "done" });
    // Closed once: the next level week changes nothing.
    expect(await step(storage, "2026-12-21", [], [grown])).toEqual({});
    // Growth that comes back is new work, on a record of its own.
    const again = await step(storage, "2027-01-25", [grown]);
    expect(again[grown]).toMatchObject({ status: "opened" });
    expect((again[grown] as { itemId: string }).itemId).not.toBe(itemId);
    expect(lervoRecords(storage).filter(({ state }) => state === "open")).toHaveLength(1);
  });

  it("sends a result given before the week judged back to its worker while the memory still grows", async () => {
    const storage = await project();
    await maintained(storage);
    const first = await step(storage, "2026-11-30", [grown]);
    const itemId = (first[grown] as { itemId: string }).itemId;
    const at = "2026-12-01T10:00:00.000Z";
    const commit = "b".repeat(40);
    const done = moveWork(
      storage,
      (ledger) =>
        finishWork(ledger, {
          itemId,
          by: maintainer,
          turnItemId: itemId,
          result: { commit, branch: null, verdict: null, messageDigest: null },
          now: at,
        }),
      { now: at },
    );
    expect(done.ok).toBe(true);
    // The week of 2026-12-07 began after the result and still grew: the result did not fix it.
    expect(await step(storage, "2026-12-07", [grown])).toEqual({
      [grown]: { status: "returned", itemId },
    });
    expect(readWorkLedger(storage).records.get(itemId)).toMatchObject({
      state: "open",
      requester: LERVO,
      worker: maintainer,
      with: maintainer,
      result: null,
      sentBack: { commit, by: [LERVO] },
    });
    // Checked again that week, it stays with its worker; no second record is opened.
    expect(await step(storage, "2026-12-07", [grown])).toEqual({
      [grown]: { status: "open", itemId },
    });
    // A result given within the week judged, before the check, may yet be what stops the growth:
    // it waits for Lervo.
    const again = "2026-12-14T09:00:00.000Z";
    expect(
      moveWork(
        storage,
        (ledger) =>
          finishWork(ledger, {
            itemId,
            by: maintainer,
            turnItemId: itemId,
            result: { commit, branch: null, verdict: null, messageDigest: null },
            now: again,
          }),
        { now: again },
      ).ok,
    ).toBe(true);
    expect(await step(storage, "2026-12-14", [grown])).toEqual({
      [grown]: { status: "open", itemId },
    });
    expect(readWorkLedger(storage).records.get(itemId)).toMatchObject({ with: LERVO });
    expect(lervoRecords(storage)).toHaveLength(1);
  });

  it("asks the agent whose finished work last changed a way out, passing over reviews, gone agents, and work that changed none", async () => {
    const storage = await project();
    const earlier: WorkAgent = { ...maintainer, agentId: other };
    await maintained(storage, earlier);
    await maintained(storage);
    // Later finished work whose commit is not a way-out commit on the base branch is passed over.
    const branchOnly: WorkAgent = { ...maintainer, agentId: `agt_${"9".repeat(24)}` };
    const at = "2026-11-25T10:00:00.000Z";
    for (const decide of [
      (ledger: Parameters<typeof assignWork>[0]) =>
        assignWork(ledger, {
          itemId: fixId,
          by: branchOnly,
          to: branchOnly,
          title: "Unmerged",
          doneWhen: "Merged",
          after: [],
          now: at,
        }),
      (ledger: Parameters<typeof assignWork>[0]) =>
        finishWork(ledger, {
          itemId: fixId,
          by: branchOnly,
          turnItemId: fixId,
          result: { commit: "a".repeat(40), branch: null, verdict: null, messageDigest: null },
          now: at,
        }),
    ])
      expect(moveWork(storage, decide, { now: at }).ok).toBe(true);
    // The newest way-out commit is named only by a review of it and by the work of an agent since
    // gone: both are passed over for the maintainer's commit before it.
    const reviewer: WorkAgent = { ...maintainer, agentId: `agt_${"8".repeat(24)}` };
    const retired: WorkAgent = { ...maintainer, agentId: `agt_${"7".repeat(24)}` };
    const commit = await wayOutCommit(storage, retired);
    finished(storage, {
      itemId: `pli_${"1".repeat(24)}`,
      worker: reviewer,
      commit,
      reviews: fixId,
    });
    finished(storage, { itemId: `pli_${"2".repeat(24)}`, worker: retired, commit, reviews: null });
    moveWork(
      storage,
      () => ({
        ok: true,
        itemId: "",
        events: [
          {
            type: "plan.work.held",
            payload: { ...retired, reason: "gone", until: null },
          },
        ],
      }),
      { now: "2026-11-27T10:00:00.000Z" },
    );
    const result = await step(storage, "2026-11-30", [grown]);
    const itemId = (result[grown] as { itemId: string }).itemId;
    expect(readWorkLedger(storage).records.get(itemId)?.worker).toEqual(maintainer);
  });

  it("gives the open record to the maintainer named now once its worker is gone", async () => {
    const storage = await project();
    const earlier: WorkAgent = { ...maintainer, agentId: other };
    await maintained(storage, earlier);
    await maintained(storage);
    const first = await step(storage, "2026-11-30", [grown]);
    const itemId = (first[grown] as { itemId: string }).itemId;
    const at = { now: "2026-12-01T10:00:00.000Z" };
    expect(
      moveWork(storage, (ledger) => retireParty(ledger, { party: maintainer, lead: earlier }), at)
        .ok,
    ).toBe(true);
    expect(await step(storage, "2026-12-07", [grown])).toEqual({
      [grown]: { status: "handed", itemId },
    });
    expect(readWorkLedger(storage).records.get(itemId)).toMatchObject({
      state: "open",
      requester: LERVO,
      worker: earlier,
      with: earlier,
    });
    expect(lervoRecords(storage)).toHaveLength(1);
  });

  it("opens nothing while readers older than the Lervo party may read the events", async () => {
    // 23 is the last schema a release without Lervo party readers may still read (ADR-0759).
    for (const schema of [22, 23] as const) {
      const storage = await project(schema);
      await maintained(storage);
      expect(await step(storage, "2026-11-30", [grown], [other])).toEqual({
        [grown]: { status: "readers_behind" },
      });
      expect(lervoRecords(storage)).toEqual([]);
    }
  });

  it("leaves the notice the only record when no finished work changed a way out", async () => {
    const storage = await project();
    expect(await step(storage, "2026-11-30", [grown])).toEqual({
      [grown]: { status: "no_maintainer" },
    });
    expect(lervoRecords(storage)).toEqual([]);
  });

  it("says when Git cannot name the maintainer, instead of reading it as nobody", async () => {
    const storage = await project();
    await rm(resolve(storage.paths.repositoryRoot, ".git"), { recursive: true, force: true });
    expect(await step(storage, "2026-11-30", [grown])).toEqual({
      [grown]: { status: "maintainer_unknown", code: "no_base_branch" },
    });
  });
});
