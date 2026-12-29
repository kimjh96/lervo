import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { eventStoreChannelLocation } from "@lervo/event-store-sqlite";
import { applyInitPlan, createInitPlan, lervoRelativePaths } from "@lervo/project";
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import { expect, it, onTestFinished, vi } from "vitest";

import type { AgentMemoryCanonResult } from "../src/agent-memory-canon.js";
import { residentMemoryCanon, startResidentMemoryCanon } from "../src/resident-memory-canon.js";
import type { AutonomousKnowledgeWorkerInput } from "../src/loop-options.js";
import { activateEventWriter } from "./knowledge-store-checkout-fixture.js";

const START = 1_000_000;
const DELAY = 45_000;

const result = (change: Partial<AgentMemoryCanonResult>): AgentMemoryCanonResult => ({
  checked: 0,
  held: 0,
  released: 0,
  failed: 0,
  calls: 0,
  oneRuleCalls: 0,
  oneRuleEntries: 0,
  suspected: 0,
  confirmed: 0,
  cleared: 0,
  unanswered: 0,
  noGap: 0,
  due: 0,
  waiting: 0,
  ended: "none_due",
  deferral: null,
  ...change,
});

function resident(outcomes: (AgentMemoryCanonResult | Error | null)[]) {
  const clock = { now: START, held: false, stopped: false };
  const deadlines: number[] = [];
  const failures: string[] = [];
  const checks: AgentMemoryCanonResult[] = [];
  const check = vi.fn(async () => {
    const next = outcomes.shift();
    if (next === undefined) throw new Error("no outcome left");
    if (next instanceof Error) throw next;
    return next;
  });
  const canon = residentMemoryCanon({
    check,
    held: async () => clock.held,
    setDeadline: (at) => void deadlines.push(at),
    onCheck: (value) => void checks.push(value),
    onFailure: (error) => void failures.push(String(error)),
    stopped: () => clock.stopped,
    now: () => clock.now,
    startDelay: () => DELAY,
  });
  return { clock, deadlines, failures, checks, check, canon };
}

it("goes on by itself while lessons are due, and waits for a cycle once none is", async () => {
  const more = result({ calls: 10, checked: 5, due: 7, ended: "time_spent" });
  const last = result({ calls: 2, checked: 1 });
  const r = resident([more, last]);
  await r.canon.run();
  expect(r.deadlines).toEqual([START + 1_000]);
  await r.canon.run();
  expect(r.deadlines).toHaveLength(1);
  expect(r.checks).toEqual([more, last]);
  // The next cycle's end arms it for what was written since.
  r.canon.arm();
  expect(r.deadlines.at(-1)).toBe(START + DELAY);
});

it("looks a minute after a change in the store, once for many, and after a pass for one during it", async () => {
  const r = resident([]);
  let end = () => undefined as void;
  r.check.mockImplementation(
    () => new Promise((resolve) => (end = () => resolve(result({ calls: 1, checked: 1 })))),
  );
  r.canon.hurry();
  r.canon.hurry();
  expect(r.deadlines).toEqual([START + 60_000]);
  const pass = r.canon.run();
  await vi.waitFor(() => expect(r.check).toHaveBeenCalledTimes(1));
  r.canon.hurry();
  expect(r.deadlines).toHaveLength(1);
  end();
  await pass;
  expect(r.deadlines).toEqual([START + 60_000, START + 60_000]);
  // Nothing changed during this one, so nothing brings another.
  const quiet = r.canon.run();
  await vi.waitFor(() => expect(r.check).toHaveBeenCalledTimes(2));
  end();
  await quiet;
  expect(r.deadlines).toHaveLength(2);
});

it("leaves a pass that is already armed where it is when the store changes", async () => {
  const deferred = result({ due: 3, ended: "deferred", deferral: "knowledge_provider_paused" });
  const r = resident([deferred]);
  const pass = r.canon.run();
  r.canon.hurry();
  await pass;
  r.canon.hurry();
  expect(r.deadlines).toEqual([START + 5 * 60_000]);
});

it("reports a deferred pass that made no call, and no pass that had nothing to do", async () => {
  const deferred = result({ due: 3, ended: "deferred", deferral: "knowledge_provider_paused" });
  const r = resident([deferred, result({}), null]);
  await r.canon.run();
  expect(r.deadlines).toEqual([START + 5 * 60_000]);
  await r.canon.run();
  await r.canon.run();
  expect(r.checks).toEqual([deferred]);
  expect(r.deadlines).toHaveLength(1);
});

it("reports a pass that found no gap in its whole time, and goes on", async () => {
  const starved = result({ noGap: 30, due: 3, ended: "time_spent" });
  const r = resident([starved]);
  await r.canon.run();
  expect(r.checks).toEqual([starved]);
  expect(r.deadlines).toEqual([START + 1_000]);
});

it("reports each failure and tries again later each time, and a cycle's end does not bring it forward", async () => {
  const r = resident([new Error("disk"), new Error("disk"), result({}), new Error("disk")]);
  await r.canon.run();
  r.canon.arm();
  await r.canon.run();
  expect(r.failures).toEqual(["Error: disk", "Error: disk"]);
  expect(r.deadlines).toEqual([START + 60_000, START + 120_000]);
  // A pass that ran through starts the waits over.
  await r.canon.run();
  await r.canon.run();
  expect(r.deadlines.at(-1)).toBe(START + 60_000);
});

it("runs one pass at a time, and arms nothing while one runs", async () => {
  const r = resident([]);
  let end = () => undefined as void;
  r.check.mockImplementationOnce(
    () => new Promise((resolve) => (end = () => resolve(result({ calls: 1, checked: 1 })))),
  );
  const first = r.canon.run();
  expect(r.canon.run()).toBe(first);
  r.canon.arm();
  expect(r.deadlines).toEqual([]);
  let settled = false;
  const settling = r.canon.settled().then(() => (settled = true));
  await new Promise((resolve) => setImmediate(resolve));
  expect(settled).toBe(false);
  end();
  await settling;
  expect(r.check).toHaveBeenCalledTimes(1);
});

it("checks nothing for a held repository, and arms nothing once the resident stopped", async () => {
  const r = resident([result({ ended: "time_spent", calls: 1 }), new Error("closed")]);
  r.clock.held = true;
  await r.canon.run();
  expect(r.check).not.toHaveBeenCalled();
  r.clock.held = false;
  r.clock.stopped = true;
  await r.canon.run();
  await r.canon.run();
  r.canon.arm();
  expect(r.deadlines).toEqual([]);
  // What the stop broke is no failure to report.
  expect(r.failures).toEqual([]);
});

it("reports a pass whose outcome its record could not keep, beside the pass's own failure", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-canon-unkept-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const state = resolve(root, lervoRelativePaths.knowledgeState);
  await mkdir(resolve(state, "agent-memory"), { recursive: true });
  await writeFile(resolve(state, "agent-memory/steps.json"), "{");
  await writeFile(resolve(state, "set-aside"), "");
  const failures: string[] = [];
  const canon = startResidentMemoryCanon(
    {
      // No project is here, so the pass fails when it opens the store.
      storage: { paths: { repositoryRoot: root } },
      onFailure: (error: unknown) => void failures.push(String(error)),
    } as unknown as AutonomousKnowledgeWorkerInput,
    { signal: new AbortController().signal, held: async () => false, setDeadline: () => undefined },
  );
  await canon.run();
  expect(failures).toHaveLength(2);
  expect(failures[0]).toMatch(
    /could not keep the outcome of the memory step canon: Error E[A-Z]+/u,
  );
  expect(failures[1]).not.toContain("ResidentStepError");
});

it("looks again after another process writes to the store, until the resident stops", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-canon-store-"));
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", resolve(root, "user-state"));
  const stop = new AbortController();
  onTestFinished(async () => {
    stop.abort();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_canon_store001" }));
  await activateEventWriter(root);
  const deadlines: number[] = [];
  const failures: unknown[] = [];
  const canon = startResidentMemoryCanon(
    {
      storage: { paths: { repositoryRoot: root } },
      provider: "claude",
      onFailure: (error: unknown) => void failures.push(error),
    } as unknown as AutonomousKnowledgeWorkerInput,
    { signal: stop.signal, held: async () => false, setDeadline: (at) => void deadlines.push(at) },
  );
  await canon.run();
  expect(failures).toEqual([]);
  expect(deadlines).toEqual([]);
  const store = await openKnowledgeStoreStorage(root);
  onTestFinished(() => store.close());
  const append = (eventId: string) =>
    store.events.append({
      eventId,
      projectId: store.manifest.projectId,
      runId: "run_canonstore",
      sessionId: "ses_canonstore",
      type: "knowledge.migration.recorded",
      schemaVersion: 20,
      occurredAt: "2026-12-01T07:00:00.000Z",
      actor: { kind: "system" },
      policyVersion: sha256("lervo.knowledge-store.v1"),
      payload: {
        projectId: store.manifest.projectId,
        repositoryId: store.manifest.projectId,
        planId: `kmp_${"4".repeat(24)}`,
        phase: "applied",
        itemCount: 0,
        planDigest: sha256("plan"),
        storeVersion: 0,
        occurredAt: "2026-12-01T07:00:00.000Z",
      },
    });
  const before = Date.now();
  append("evt_canonstore1");
  await vi.waitFor(() => expect(deadlines).toHaveLength(1));
  expect(deadlines[0]! - before).toBeGreaterThanOrEqual(60_000);
  // A stop gives back the channel it listened on.
  const { run } = eventStoreChannelLocation(resolve(store.directory!, "events.sqlite"));
  const listening = async () => (await readdir(run)).filter((name) => name.endsWith(".fifo"));
  expect(await listening()).toHaveLength(1);
  stop.abort();
  expect(await listening()).toEqual([]);
  append("evt_canonstore2");
  expect(deadlines).toHaveLength(1);
});
