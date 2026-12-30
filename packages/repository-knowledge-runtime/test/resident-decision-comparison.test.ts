import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  DECISION_COMPARISON_STATE_PATH,
  openDecisionComparisonStore,
} from "@lervo/repository-knowledge";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import {
  runDecisionComparisonPass,
  type DecisionComparisonPassResult,
} from "../src/decision-comparison-pass.js";
import type { AutonomousKnowledgeWorkerInput } from "../src/loop-options.js";
import {
  nextDecisionComparisonPass,
  startResidentDecisionComparison,
} from "../src/resident-decision-comparison.js";
import type { RunResidentJudgment } from "../src/resident-judgments.js";
import { watchResidentInputs } from "../src/resident-input-watch.js";

vi.mock("../src/decision-comparison-pass.js", () => ({ runDecisionComparisonPass: vi.fn() }));
beforeEach(() => void vi.mocked(runDecisionComparisonPass).mockReset());

const NOW = Date.parse("2026-12-28T12:00:00.000Z");
const result = (
  change: Partial<DecisionComparisonPassResult> = {},
): DecisionComparisonPassResult => ({
  calls: 0,
  backlogCalls: 0,
  failed: 0,
  noGap: 0,
  openRequested: 0,
  openBacklog: 0,
  ended: "none_due",
  deferral: null,
  resumeAt: null,
  ...change,
});

function repository() {
  const root = mkdtempSync(join(tmpdir(), "lervo-decision-resident-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(dirname(resolve(root, DECISION_COMPARISON_STATE_PATH)), { recursive: true });
  return root;
}

function request(root: string, blob: string) {
  const store = openDecisionComparisonStore(root, "create", { now: new Date() })!;
  store.request({ checkout: root, path: "a.md", blob, requestedAt: new Date().toISOString() });
  store.close();
}

function resident(root: string, judge?: RunResidentJudgment) {
  const deadlines: number[] = [];
  const failures: unknown[] = [];
  const told: DecisionComparisonPassResult[] = [];
  const work = startResidentDecisionComparison(
    {
      storage: { paths: { repositoryRoot: root } },
      provider: "claude",
      judge,
      onFailure: (error: unknown) => void failures.push(error),
      onDecisionComparison: (value: DecisionComparisonPassResult) => void told.push(value),
    } as unknown as AutonomousKnowledgeWorkerInput,
    {
      signal: new AbortController().signal,
      held: async () => false,
      setDeadline: (at) => void deadlines.push(at),
    },
  );
  return { work, deadlines, failures, told };
}

describe("when the next pass is due (ADR-1065)", () => {
  const LATER = "2026-12-28T12:30:00.000Z";
  const minutes = (count: number) => count * 60_000;

  it.each([
    ["time_spent", null, { inMilliseconds: 1_000, orSooner: false }],
    ["request_arrived", null, { inMilliseconds: 1_000, orSooner: false }],
    // A pause is not cut short by a commit; a rebuilt web may be used at once.
    ["deferred", null, { inMilliseconds: minutes(5), orSooner: false }],
    ["relation_web_stale", null, { inMilliseconds: minutes(5), orSooner: true }],
    ["none_due", null, null],
    ["none_due", LATER, { inMilliseconds: minutes(30), orSooner: true }],
    ["budget_spent", LATER, { inMilliseconds: minutes(30), orSooner: true }],
    ["no_records", null, null],
    ["stopped", null, null],
  ] as const)("after %s with a retry at %s", (ended, resumeAt, next) => {
    expect(nextDecisionComparisonPass(result({ ended, resumeAt }), NOW)).toEqual(next);
  });
});

describe("the comparison beside the resident's cycles (ADR-1065)", () => {
  it("runs soon after a commit asked, and not for a request a pass has read", async () => {
    const root = repository();
    const { work, deadlines, failures } = resident(root);
    // Nobody asked yet, and looking creates no store.
    work.hurry();
    expect(deadlines).toEqual([]);
    request(root, "1");
    work.hurry();
    expect(deadlines).toHaveLength(1);
    expect(deadlines[0]! - Date.now()).toBeLessThanOrEqual(1_000);
    vi.mocked(runDecisionComparisonPass).mockImplementationOnce(async (_context, seen) => {
      const store = openDecisionComparisonStore(root, "existing", { now: new Date() })!;
      seen.look(store.requests());
      store.close();
      return result();
    });
    await work.run();
    work.hurry();
    expect(deadlines).toHaveLength(1);
    request(root, "2");
    work.hurry();
    expect(deadlines).toHaveLength(2);
    expect(failures).toEqual([]);
  });

  it("knows the requests a pass read in another process, also after one that read none", async () => {
    const root = repository();
    request(root, "1");
    const looked = [
      { checkout: root, path: "a.md", blob: "1", requestedAt: "2026-12-28T12:00:00Z" },
    ];
    const judge = vi
      .fn()
      .mockResolvedValueOnce({ result: result(), looked })
      .mockResolvedValueOnce({ result: result(), looked: null });
    const { work, deadlines, failures } = resident(root, judge as RunResidentJudgment);
    await work.run();
    work.hurry();
    await work.run();
    work.hurry();
    expect(deadlines).toEqual([]);
    request(root, "2");
    work.hurry();
    expect(deadlines).toHaveLength(1);
    expect(failures).toEqual([]);
    expect(vi.mocked(runDecisionComparisonPass)).not.toHaveBeenCalled();
    expect(judge).toHaveBeenLastCalledWith(
      "decision_comparison",
      { repositoryRoot: root, provider: "claude" },
      { signal: expect.any(AbortSignal), onFailure: expect.any(Function) },
    );
  });

  it("tells a pass that called or could not work, and not one with nothing due", async () => {
    const { work, told } = resident(repository());
    const outcomes = [
      result(),
      result({ ended: "budget_spent", resumeAt: "2100-01-01T00:00:00.000Z" }),
      result({ calls: 1 }),
      result({ noGap: 1, ended: "time_spent" }),
      result({ ended: "deferred", deferral: "knowledge_provider_paused" }),
      result({ ended: "relation_web_stale" }),
    ];
    for (const outcome of outcomes) {
      vi.mocked(runDecisionComparisonPass).mockResolvedValueOnce(outcome);
      await work.run();
    }
    expect(told).toEqual(outcomes.slice(2));
  });

  it("reports a pass that throws and waits before the next, whatever asks meanwhile", async () => {
    const root = repository();
    const { work, deadlines, failures } = resident(root);
    const blocked = new Error("blocked store");
    vi.mocked(runDecisionComparisonPass).mockRejectedValueOnce(blocked);
    await work.run();
    expect(failures).toEqual([blocked]);
    request(root, "1");
    work.hurry();
    work.arm();
    expect(deadlines).toHaveLength(1);
    expect(deadlines[0]! - Date.now()).toBeGreaterThan(50_000);
  });
});

it("hears a commit's request through the watched store file (ADR-1065)", async () => {
  const root = repository();
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", join(root, "user-state"));
  onTestFinished(() => void vi.unstubAllEnvs());
  const onDecisionStore = vi.fn();
  const watch = watchResidentInputs({
    repositoryRoot: root,
    projection: false,
    onProjectionInput: () => undefined,
    onHoldStore: () => undefined,
    onDecisionStore,
  });
  onTestFinished(() => watch.stop());
  request(root, "1");
  await vi.waitFor(() => expect(onDecisionStore).toHaveBeenCalled(), { timeout: 10_000 });
});
