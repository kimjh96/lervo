import { execFileSync } from "node:child_process";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  canonicalJson,
  lintRepositoryKnowledge,
  type KnowledgeConvergenceInput,
} from "@lervo/repository-knowledge";

import {
  assertConvergenceSourceCurrent,
  assertConvergenceSourceExact,
} from "../src/convergence-source-fence.js";
import { runOwnerRuleDayReportCycle } from "../src/owner-rule-day-report-cycle.js";
import { captureConvergenceSources } from "../src/source-capture.js";
import type { ConvergenceSourceObservation } from "../src/source-observation.js";
import type { ConvergenceRuntimeContext } from "../src/stage-context.js";
import { durableEffectState, durableStateChanges } from "./durable-effect-state.js";
import { sweepSourceFences, type Fixture } from "./effect-fence-sweep.js";
import { falseKeptReadings } from "./false-kept-readings.js";
import { fixture } from "./fixture.js";

// The sweep's own failure modes: each test hands it a worker that misbehaves on purpose.
// Every refusal is recorded where it is raised, so the sweep can tell which fence refused.
vi.mock("../src/failure.js", async (load) =>
  (await import("./fence-refusal-recorder.js")).recordingFailureModule(
    await load<typeof import("../src/failure.js")>(),
  ),
);

const fixtures: Fixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function boundState() {
  // Schema version 8 admits the event the misbehaving worker appends.
  const f = await fixture(false, false, false, 0, 8);
  fixtures.push(f);
  const state = {
    obligationId: "kconv_harness",
    snapshotHash: captureConvergenceSources(f.root, "sha256:policy").snapshotHash,
    receipts: [],
    stageData: {},
    baseline: { policyHash: "sha256:policy" },
  } as unknown as KnowledgeConvergenceInput;
  const context = (observation: ConvergenceSourceObservation) =>
    ({
      storage: f.storage,
      signal: new AbortController().signal,
      sourceObservation: observation,
    }) as unknown as ConvergenceRuntimeContext;
  return { f, state, context };
}

const sweep = (f: Fixture, run: (observation: ConvergenceSourceObservation) => Promise<unknown>) =>
  sweepSourceFences({
    f,
    mutatedPath: "README.md",
    cycles: 1,
    at: "exact",
    inject: () => true,
    done: async () => true,
    run,
  });

it("observes artifacts in the content store", async () => {
  const { f } = await boundState();
  const before = durableEffectState(f, "README.md");
  await f.artifacts.put(canonicalJson({ kind: "convergence_asset_settlement", assets: [] }));
  expect(durableStateChanges(before, durableEffectState(f, "README.md"))).toEqual([
    expect.stringMatching(/^artifacts: \+\["convergence_asset_settlement:/u),
  ]);
});

it("exempts the readings a document check keeps, and no other file beside them", async () => {
  const { f } = await boundState();
  const before = durableEffectState(f, "README.md");
  await lintRepositoryKnowledge(f.root, { preparationCache: "reuse" });
  const kept = resolve(f.root, ".lervo/state/knowledge/indexes/query-preparation");
  expect(await readdir(kept)).toContain("file-reads.cache");
  expect(durableStateChanges(before, durableEffectState(f, "README.md"))).toEqual([]);
  await writeFile(resolve(kept, "settled.json"), "{}");
  expect(durableStateChanges(before, durableEffectState(f, "README.md"))).toEqual([
    expect.stringContaining("query-preparation/settled.json"),
  ]);
});

it("proves the kept readings on edits that change no size, from readings that are used", async () => {
  const { f } = await boundState();
  const page = (index: number, word: string) =>
    writeFile(resolve(f.root, `docs/pages/${index}.md`), `# Page ${index}\n\nThe ${word} line.\n`);
  await mkdir(resolve(f.root, "docs/pages"), { recursive: true });
  // So many files that one edit is followed from the kept scan instead of scanned in full.
  for (let index = 0; index < 40; index++) await page(index, "first");
  const later = (minutes: number) =>
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + minutes * 60_000 });
  try {
    // Past the moments after a write in which no reading of the file is kept.
    later(1);
    expect(await falseKeptReadings(f.root)).toEqual([]);
    await page(1, "other");
    expect(await falseKeptReadings(f.root)).toEqual([]);
    // More than one file in ten: the scan is made in full, from the kept reading of each file.
    for (let index = 0; index < 20; index++) await page(index, "third");
    later(2);
    expect(await falseKeptReadings(f.root)).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("proves the kept concepts on an edit of a concept file that changes no size", async () => {
  const { f } = await boundState();
  const conceptId = `concept_${"a".repeat(24)}`;
  const path = `.lervo/state/knowledge/current/structural/concepts/aa/${conceptId}.yaml`;
  const conceptTitled = async (title: string) => {
    const fields = ["schemaVersion: 1", `conceptId: ${conceptId}`, `title: ${title}`];
    fields.push("path: docs/a.md", "ownership: user", "sourceUnitVersionIds: []", "");
    await mkdir(dirname(resolve(f.root, path)), { recursive: true });
    await writeFile(resolve(f.root, path), fields.join("\n"));
  };
  await conceptTitled("First");
  // Past the moments after a write in which no reading of the file is kept.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
  try {
    expect(await falseKeptReadings(f.root)).toEqual([]);
    const kept = resolve(f.root, ".lervo/state/knowledge/indexes/query-preparation");
    expect(await readdir(kept)).toContain("concept-files.cache");
    await conceptTitled("Other");
    expect(await falseKeptReadings(f.root)).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("proves the kept staleness judgments on a commit that leaves the judged document alone", async () => {
  const { f } = await boundState();
  const git = (...args: string[]) => execFileSync("git", ["-C", f.root, ...args]);
  const commitTool = async (word: string) => {
    await writeFile(resolve(f.root, "src/tool.ts"), `export const tool = "${word}";\n`);
    git("add", "src/tool.ts", "docs/tool.md");
    git("commit", "-qm", `tool ${word}`);
  };
  await mkdir(resolve(f.root, "src"), { recursive: true });
  await writeFile(resolve(f.root, "docs/tool.md"), "# Tool\n\nIt is `src/tool.ts`.\n");
  await commitTool("first");
  expect(await falseKeptReadings(f.root)).toEqual([]);
  await commitTool("other");
  const { documentStaleness } = await lintRepositoryKnowledge(f.root);
  expect(documentStaleness?.verificationDue).toBe(1);
  expect(await falseKeptReadings(f.root)).toEqual([]);
});

it("fails an event appended after an exact fence refused", async () => {
  const { f, state, context } = await boundState();
  const result = await sweep(f, async (observation) => {
    try {
      assertConvergenceSourceExact(context(observation), state);
    } catch (error) {
      const occurredAt = new Date().toISOString();
      f.storage.events.append({
        eventId: `evt_${"0".repeat(32)}`,
        projectId: f.storage.manifest.projectId,
        runId: `run_${"0".repeat(32)}`,
        sessionId: `ses_${"0".repeat(32)}`,
        type: "knowledge.skill.retired",
        schemaVersion: 8,
        occurredAt,
        actor: { kind: "system" },
        policyVersion: `sha256:${"0".repeat(64)}`,
        payload: {
          skillName: "harness",
          versionHash: `sha256:${"0".repeat(64)}`,
          retirementCommit: "0".repeat(40),
          occurredAt,
        },
      });
      throw error;
    }
  });
  expect(result.violations).toContainEqual(
    expect.stringContaining("event knowledge.skill.retired after the refusing fence"),
  );
});

it("credits no exact fence with a refusal a later decision check raised", async () => {
  const { f, state, context } = await boundState();
  const result = await sweep(f, async (observation) => {
    // The exact capture sees the edit but nothing compares it; a decision check refuses later.
    observation.exact("sha256:policy");
    await assertConvergenceSourceCurrent(context(observation), state);
  });
  expect(result.violations).toContainEqual(expect.stringContaining("no refusal by this fence"));
});

// The worker writes the previous day's owner rule report while a convergence runs, once the time
// that closes the day has passed. The clock is given, so the tests hold at any hour.
const reportAfterRefusal =
  (
    { f, state, context }: Awaited<ReturnType<typeof boundState>>,
    now: string,
    then: () => Promise<void> = async () => undefined,
  ) =>
  async (observation: ConvergenceSourceObservation) => {
    try {
      assertConvergenceSourceExact(context(observation), state);
    } catch (error) {
      reports.push(
        await runOwnerRuleDayReportCycle({
          root: f.root,
          now: new Date(now),
          rules: async () => ({ rules: [], unreadable: [] }),
          actionChecks: async ({ afterSeq }) => ({ afterSeq, throughSeq: afterSeq, records: [] }),
        }),
      );
      await then();
      throw error;
    }
  };
const reports: Awaited<ReturnType<typeof runOwnerRuleDayReportCycle>>[] = [];
afterEach(() => reports.splice(0));

it("passes a run that crosses the time the day's owner rule report is written", async () => {
  const bound = await boundState();
  const before = await sweep(bound.f, reportAfterRefusal(bound, "2026-12-24T00:00:00.000Z"));
  const after = await sweep(bound.f, reportAfterRefusal(bound, "2026-12-24T12:00:00.000Z"));
  expect(reports.map((report) => report.status)).toEqual(["waiting", "written"]);
  expect([...before.violations, ...after.violations]).toEqual([]);
});

it("still fails another private state write beside the day's owner rule report", async () => {
  const bound = await boundState();
  const result = await sweep(
    bound.f,
    reportAfterRefusal(bound, "2026-12-24T12:00:00.000Z", () =>
      writeFile(resolve(bound.f.root, ".lervo/state/knowledge/rule-reports/latest.json"), "{}\n"),
    ),
  );
  expect(reports.map((report) => report.status)).toEqual(["written"]);
  expect(result.violations).toEqual([
    expect.stringMatching(
      /^.+: state: \+\["knowledge\/rule-reports\/latest\.json:[\da-f]+"\] -\[\] after/u,
    ),
  ]);
});
