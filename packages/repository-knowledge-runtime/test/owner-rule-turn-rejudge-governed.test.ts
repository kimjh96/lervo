import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { ProjectStorage } from "@lervo/project-storage";
import { afterEach, expect, it, vi } from "vitest";

import { readTurnJudgments, writeTurnJudgments } from "../src/owner-rule-turn-judgments.js";
import { runOwnerRuleTurnRejudgeCycle } from "../src/owner-rule-turn-rejudge-cycle.js";

const calls = vi.hoisted(() => ({
  purposes: [] as unknown[],
  prompts: [] as string[],
  tiers: [] as unknown[],
  /** Admissions the host grants before it is full; each cycle resets `admitted`. */
  admitted: 0,
  capacity: Number.POSITIVE_INFINITY,
}));
vi.mock("../src/background-provider.js", () => ({
  admittedBackgroundContext: vi.fn(async (context: unknown) => context),
  backgroundProviderOptions: vi.fn((_context: unknown, tier?: unknown) => {
    calls.tiers.push(tier);
    return {};
  }),
}));
vi.mock("../src/change-review-host.js", () => ({ knowledgeReviewCallCeiling: vi.fn() }));
vi.mock("../src/provider-admission.js", () => ({
  acquireKnowledgeProviderAdmission: vi.fn(async (input: { purpose?: unknown }) => {
    calls.purposes.push(input.purpose);
    if (calls.admitted >= calls.capacity) return null;
    calls.admitted += 1;
    return { release: async () => undefined, observationHash: `sha256:${"a".repeat(64)}` };
  }),
}));
vi.mock("@lervo/execution-contract", async (original) => ({
  ...(await original<object>()),
  recordTurnMeasurement: vi.fn(async () => undefined),
}));
vi.mock("@lervo/repository-knowledge-compiler", async (original) => ({
  ...(await original<object>()),
  createNoCapabilityProviderJsonRunner: vi.fn(async (options: { systemPrompt: string }) => ({
    resolve: async () => {
      calls.prompts.push(options.systemPrompt);
      return options.systemPrompt.startsWith("You judge")
        ? {
            schemaVersion: 1,
            kept: [],
            notJudgeable: [],
            violated: [
              {
                rule: 0,
                violations: [
                  { kind: "message", index: 0, quote: "Now the diffs." },
                  { kind: "message", index: 1, quote: "Merging it." },
                ],
              },
            ],
          }
        : { schemaVersion: 1, verdict: "violation", promise: true, why: "Merging.", record: null };
    },
  })),
}));

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const now = new Date("2026-12-06T12:00:00.000Z");
const assistant = (id: string, text: string) =>
  JSON.stringify({
    type: "assistant",
    message: { id, model: "m", content: [{ type: "text", text }] },
  });

it("finishes a turn with two suspects through the governed call in one cycle of one quantum while a turn runs (ADR-0745)", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-governed-"));
  roots.push(root);
  const path = resolve(root, "session.jsonl");
  await writeFile(
    path,
    `${[assistant("m1", "Now the diffs."), assistant("m2", "Merging it.")].join("\n")}\n`,
  );
  await writeTurnJudgments(
    root,
    [
      {
        turnKey: "t1",
        at: now.toISOString(),
        updatedAt: now.toISOString(),
        agentId: null,
        sessionDigest: "s",
        turnDigest: "d",
        provider: "claude",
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
  const quantum = { remaining: 1 };
  const result = await runOwnerRuleTurnRejudgeCycle(
    {
      storage: {
        paths: { repositoryRoot: root },
        manifest: { projectId: "prj_test" },
      } as unknown as ProjectStorage,
      provider: "claude",
      signal: new AbortController().signal,
      liveWorkPending: async () => true,
      providerQuantum: quantum,
      now: () => now,
    },
    {
      rules: async () => [
        {
          ruleId: "rule_a",
          contentHash: "sha256:a",
          text: "Owner rule rule_a:\n# Korean\n\nAll language is Korean.",
        },
      ],
    },
  );
  expect(result).toEqual({ status: "judged", turnKey: "t1" });
  expect(calls.prompts).toHaveLength(3);
  expect(calls.tiers).toEqual([undefined, undefined, undefined]);
  expect(calls.purposes).toEqual([
    "owner_rule_turn_rejudge",
    "owner_rule_turn_rejudge",
    "owner_rule_turn_rejudge",
  ]);
  // The cycle's quantum is left for the rest of its work.
  expect(quantum.remaining).toBe(1);
  expect((await readTurnJudgments(root, now))[0]).toMatchObject({
    status: "judged",
    violations: [{ quote: "Now the diffs." }, { quote: "Merging it." }],
  });
});

it("asks the check of a promise on the strong tier, and the judgment on the caller's (ADR-1131)", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-governed-"));
  roots.push(root);
  const path = resolve(root, "session.jsonl");
  await writeFile(
    path,
    `${[assistant("m1", "Now the diffs."), assistant("m2", "Merging it.")].join("\n")}\n`,
  );
  await writeTurnJudgments(
    root,
    [
      {
        turnKey: "t1",
        at: now.toISOString(),
        updatedAt: now.toISOString(),
        agentId: "agt_a",
        sessionDigest: "s",
        turnDigest: "d",
        provider: "claude",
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
  calls.tiers.length = 0;
  await runOwnerRuleTurnRejudgeCycle(
    {
      storage: {
        paths: { repositoryRoot: root },
        manifest: { projectId: "prj_test" },
      } as unknown as ProjectStorage,
      provider: "claude",
      signal: new AbortController().signal,
      liveWorkPending: async () => false,
      providerQuantum: { remaining: 1 },
      now: () => now,
    },
    { rules: async () => [], instructions: async () => [], openWork: () => [] },
  );
  // The judgment names the requirement twice, and a promise is checked in the last message alone.
  expect(calls.tiers).toEqual([undefined, "strong"]);
  expect(await readTurnJudgments(root, now)).toMatchObject([
    { status: "judged", violations: [{ quote: "Merging it." }] },
  ]);
});

it("stops judging a turn again after three judgment calls whose checks were held back (ADR-0738)", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-governed-"));
  roots.push(root);
  const path = resolve(root, "session.jsonl");
  await writeFile(
    path,
    `${[assistant("m1", "Now the diffs."), assistant("m2", "Merging it.")].join("\n")}\n`,
  );
  await writeTurnJudgments(
    root,
    [
      {
        turnKey: "t1",
        at: now.toISOString(),
        updatedAt: now.toISOString(),
        agentId: null,
        sessionDigest: "s",
        turnDigest: "d",
        provider: "claude",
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
  const context = {
    storage: {
      paths: { repositoryRoot: root },
      manifest: { projectId: "prj_test" },
    } as unknown as ProjectStorage,
    provider: "claude" as const,
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    providerQuantum: { remaining: 1 },
    now: () => now,
  };
  const options = {
    rules: async () => [
      {
        ruleId: "rule_a",
        contentHash: "sha256:a",
        text: "Owner rule rule_a:\n# Korean\n\nAll language is Korean.",
      },
    ],
  };
  // The host admits the judgment and is full by the first check, every cycle; the result names
  // the hold, so a draining cycle asks again (ADR-0773) while the judge calls stay counted.
  calls.capacity = 1;
  calls.prompts.length = 0;
  for (let cycle = 0; cycle < 3; cycle += 1) {
    calls.admitted = 0;
    expect(await runOwnerRuleTurnRejudgeCycle(context, options)).toEqual({
      status: "deferred",
      turnKey: "t1",
      hold: "knowledge_capacity_unavailable",
    });
  }
  expect((await readTurnJudgments(root, now))[0]).toMatchObject({
    status: "unchecked",
    residentJudgeCalls: 3,
  });
  calls.admitted = 0;
  expect(await runOwnerRuleTurnRejudgeCycle(context, options)).toEqual({ status: "idle" });
  expect(calls.prompts.filter((prompt) => prompt.startsWith("You judge"))).toHaveLength(3);
  calls.capacity = Number.POSITIVE_INFINITY;
});
