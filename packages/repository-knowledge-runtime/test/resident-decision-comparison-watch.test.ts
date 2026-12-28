// ADR-1065: the resident's comparison on the real file watch, store, and pass. The store it opens to
// see what is new is the file it watches, so its own reading must not wake it.
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { DECISION_COMPARISON_STATE_PATH } from "@lervo/repository-knowledge";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import type { DecisionComparisonPassResult } from "../src/decision-comparison-pass.js";
import type { AutonomousKnowledgeWorkerInput } from "../src/loop-options.js";
import { startResidentDecisionComparison } from "../src/resident-decision-comparison.js";
import { watchResidentInputs } from "../src/resident-input-watch.js";
import { inStore, OLDER, olderRecord, record, setup } from "./decision-comparison-fixture.js";
import { resetModel } from "./decision-comparison-model.js";

const web = vi.hoisted(() => ({ stale: false }));
vi.mock("../src/instruction-capture-assessment.js", async (original) =>
  (await import("./decision-comparison-model.js")).scriptedAssessment(original),
);
vi.mock("../src/relation-web-at-head.js", async (original) => {
  const real = await original<typeof import("../src/relation-web-at-head.js")>();
  return {
    ...real,
    relationWebAtHead: async (...input: Parameters<typeof real.relationWebAtHead>) =>
      web.stale ? false : real.relationWebAtHead(...input),
  };
});
beforeEach(() => {
  resetModel();
  web.stale = false;
});

const SETTLE = { timeout: 40_000, interval: 50 };
/** The loop this guards against turned about 20 times a second, and a stale pass once a second. */
const QUIET_MILLISECONDS = 3_000;

type Fixture = Awaited<ReturnType<typeof setup>>;

/** The resident's own wiring: the watch hurries the work, and a deadline runs it. */
async function resident({ f, root }: Fixture) {
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", join(root, ".lervo/user-state"));
  const stop = new AbortController();
  const failures: unknown[] = [];
  const told: DecisionComparisonPassResult[] = [];
  let runs = 0;
  let heard = 0;
  let timer: NodeJS.Timeout | undefined;
  let due = Infinity;
  const work = startResidentDecisionComparison(
    {
      storage: f.storage,
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      onFailure: (error: unknown) => void failures.push(error),
      onDecisionComparison: (value: DecisionComparisonPassResult) => void told.push(value),
    } as unknown as AutonomousKnowledgeWorkerInput,
    {
      signal: stop.signal,
      held: async () => false,
      setDeadline: (at) => {
        if (at >= due) return;
        due = at;
        clearTimeout(timer);
        timer = setTimeout(
          () => {
            due = Infinity;
            runs += 1;
            void work.run();
          },
          Math.max(0, at - Date.now()),
        );
      },
    },
  );
  const watch = watchResidentInputs({
    repositoryRoot: root,
    projection: false,
    onProjectionInput: () => undefined,
    onHoldStore: () => undefined,
    onDecisionStore: () => {
      heard += 1;
      work.hurry();
    },
  });
  onTestFinished(async () => {
    stop.abort();
    clearTimeout(timer);
    await work.settled();
    await watch.stop();
    vi.unstubAllEnvs();
  });
  return { failures, told, runs: () => runs, heard: () => heard };
}

function request(root: string, number: string) {
  const content = record(number, "New", `A caller waits ${Number(number)} minutes.`);
  const blob = execFileSync("git", ["-C", root, "hash-object", "-w", "--stdin"], {
    encoding: "utf8",
    input: content,
  }).trim();
  const path = `docs/specs/decisions/${number}-new.md`;
  inStore(root, (store) =>
    store.request({ checkout: root, path, blob, requestedAt: new Date().toISOString() }),
  );
}

it("leaves the store's file untouched when it only reads it", async () => {
  const { root } = await setup({ [OLDER]: olderRecord });
  request(root, "0003");
  const changedAt = () =>
    statSync(resolve(root, DECISION_COMPARISON_STATE_PATH), { bigint: true }).ctimeNs;
  const before = changedAt();
  expect(inStore(root, (store) => store.requests())).toHaveLength(1);
  expect(changedAt()).toBe(before);
});

it("hears nothing more once a request is answered and nothing is due", async () => {
  const fixture = await setup({ [OLDER]: olderRecord });
  const { failures, told, runs, heard } = await resident(fixture);
  request(fixture.root, "0003");
  await vi.waitFor(() => {
    expect(told.at(-1)?.ended).toBe("none_due");
    expect(told.at(-1)?.openRequested).toBe(0);
  }, SETTLE);
  await sleep(1_500);
  const before = { heard: heard(), runs: runs() };
  expect(before.heard).toBeGreaterThan(0);
  await sleep(QUIET_MILLISECONDS);
  expect({ heard: heard(), runs: runs() }).toEqual(before);
  expect(failures).toEqual([]);
}, 60_000);

it("keeps the wait after a stale web until a request that pass did not read", async () => {
  const fixture = await setup({ [OLDER]: olderRecord });
  web.stale = true;
  const { failures, told, runs, heard } = await resident(fixture);
  request(fixture.root, "0003");
  await vi.waitFor(() => expect(told).toHaveLength(1), SETTLE);
  // Another checkout's work writes the store without asking anything.
  const before = heard();
  inStore(fixture.root, (store) => store.noteCall("2026-12-28", "backlog"));
  await vi.waitFor(() => expect(heard()).toBeGreaterThan(before), SETTLE);
  await sleep(QUIET_MILLISECONDS);
  expect(told.map(({ ended }) => ended)).toEqual(["relation_web_stale"]);
  expect(runs()).toBe(1);
  request(fixture.root, "0004");
  await vi.waitFor(() => expect(told).toHaveLength(2), SETTLE);
  expect(failures).toEqual([]);
}, 60_000);
