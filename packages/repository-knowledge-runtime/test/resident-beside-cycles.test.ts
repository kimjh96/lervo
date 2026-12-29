import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { AutonomousKnowledgeWorkerInput } from "../src/loop-options.js";
import { startResidentWorkBesideCycles } from "../src/resident-beside-cycles.js";
import type { ResidentDeadline } from "../src/resident-deadlines.js";
import { RETENTION_START_DELAY_MILLISECONDS } from "../src/resident-retention.js";

const NOON = Date.parse("2026-12-25T12:00:00.000Z");

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lervo-beside-cycles-"));
  vi.useFakeTimers({ toFake: ["Date"], now: NOON });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

function start(signal: AbortSignal) {
  const armed = new Map<ResidentDeadline, number | null>();
  const beside = startResidentWorkBesideCycles(
    {
      storage: { paths: { repositoryRoot: root, knowledgeState: join(root, "knowledge") } },
      onFailure: vi.fn(),
    } as unknown as AutonomousKnowledgeWorkerInput,
    {
      signal,
      held: async () => false,
      cycleRunning: () => false,
      setDeadline: (name, at) => armed.set(name, at),
      wake: vi.fn(),
    },
  );
  return { armed, beside };
}

const NAMES = ["ci_runs", "decision_comparison", "memory_canon", "memory_ground", "retention"];

it("arms each work within the start delay, before and again after a cycle", async () => {
  const { armed, beside } = start(new AbortController().signal);
  await vi.waitFor(() => expect([...armed.keys()].sort()).toEqual(NAMES));
  const { minimum, maximum } = RETENTION_START_DELAY_MILLISECONDS;
  // Waiting moves the fake clock, and each work draws its delay at the time it arms.
  const armedBy = Date.now();
  for (const at of armed.values()) {
    expect(at).toBeGreaterThanOrEqual(NOON + minimum);
    expect(at).toBeLessThan(armedBy + maximum);
  }
  // The two memory judgments and the comparison armed at start have not run yet, so a cycle's end
  // moves none of them.
  armed.clear();
  beside.afterCycle();
  await vi.waitFor(() => expect([...armed.keys()].sort()).toEqual(["ci_runs", "retention"]));
});

it("arms nothing once the resident stopped", async () => {
  const controller = new AbortController();
  const { armed, beside } = start(controller.signal);
  await vi.waitFor(() => expect([...armed.keys()].sort()).toEqual(NAMES));
  controller.abort();
  armed.clear();
  beside.afterCycle();
  await new Promise((settle) => setTimeout(settle, 50));
  expect([...armed.keys()]).toEqual([]);
});
