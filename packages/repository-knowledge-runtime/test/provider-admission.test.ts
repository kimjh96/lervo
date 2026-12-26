import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import {
  acquireKnowledgeProviderAdmission,
  pauseKnowledgeProvider,
  knowledgeProviderAdmissionState,
} from "../src/provider-admission.js";
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});
async function host() {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-admission-"));
  directories.push(directory);
  return { directory, provider: "claude" as const, liveWorkPending: async () => false };
}
it("shares two host slots across providers, one per repository, and preserves waiter order", async () => {
  const input = await host();
  const first = await acquireKnowledgeProviderAdmission({ ...input, repositoryRoot: "/repo/a" });
  const second = await acquireKnowledgeProviderAdmission({
    ...input,
    provider: "codex",
    repositoryRoot: "/repo/b",
  });
  expect(first).not.toBeNull();
  expect(second).not.toBeNull();
  expect(
    await acquireKnowledgeProviderAdmission({ ...input, repositoryRoot: "/repo/a" }),
  ).toBeNull();
  expect(
    await acquireKnowledgeProviderAdmission({ ...input, repositoryRoot: "/repo/c" }),
  ).toBeNull();
  expect(
    await acquireKnowledgeProviderAdmission({ ...input, repositoryRoot: "/repo/d" }),
  ).toBeNull();
  await first!.release();
  expect(
    await acquireKnowledgeProviderAdmission({ ...input, repositoryRoot: "/repo/d" }),
  ).toBeNull();
  const third = await acquireKnowledgeProviderAdmission({ ...input, repositoryRoot: "/repo/c" });
  expect(third).not.toBeNull();
  await second!.release();
  await third!.release();
  await first!.release();
});
it("reclaims an interrupted owner's active slot before its timeout", async () => {
  const input = await host();
  const initial = await acquireKnowledgeProviderAdmission({
    ...input,
    repositoryRoot: "/repo/initial",
  });
  await initial!.release();
  const exited = spawnSync(process.execPath, ["-e", ""], { encoding: "utf8" });
  expect(exited.status).toBe(0);
  const db = new DatabaseSync(resolve(input.directory, "admission.sqlite"));
  try {
    const now = Date.now();
    const repositoryHash = `sha256:${createHash("sha256").update(resolve("/repo/dead")).digest("hex")}`;
    db.prepare(
      "INSERT INTO requests(repository_hash,owner_pid,requested_at,last_seen_at,provider,purpose,nonce,acquired_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)",
    ).run(repositoryHash, exited.pid, now, now, "codex", null, "interrupted", now, now + 600_000);
  } finally {
    db.close();
  }
  const recovered = await acquireKnowledgeProviderAdmission({
    ...input,
    provider: "codex",
    repositoryRoot: "/repo/dead",
  });
  expect(recovered).not.toBeNull();
  await recovered!.release();
});
it("yields to live work beyond its share and never guesses an unknown provider reset", async () => {
  const input = await host();
  const shared = await acquireKnowledgeProviderAdmission({
    ...input,
    repositoryRoot: "/repo/a",
    liveWorkPending: async () => true,
  });
  expect(shared).not.toBeNull();
  // The share's one call is in flight: another repository's call yields to the running turn.
  await expect(
    acquireKnowledgeProviderAdmission({
      ...input,
      repositoryRoot: "/repo/b",
      liveWorkPending: async () => true,
    }),
  ).rejects.toMatchObject({ code: "knowledge_foreground_yield" });
  await shared!.release();
  await pauseKnowledgeProvider({
    ...input,
    reason: "quota",
    observationHash: `sha256:${"a".repeat(64)}`,
    resetAt: null,
  });
  expect(
    await knowledgeProviderAdmissionState({ ...input, now: new Date("2099-01-01") }),
  ).toMatchObject({ paused: true, resetAt: null, activeCalls: 0 });
  await expect(
    acquireKnowledgeProviderAdmission({ ...input, repositoryRoot: "/repo/a" }),
  ).rejects.toMatchObject({ code: "knowledge_provider_paused" });
  const other = await acquireKnowledgeProviderAdmission({
    ...input,
    provider: "codex",
    repositoryRoot: "/repo/b",
  });
  expect(other).not.toBeNull();
  await other!.release();
});
it("resumes only after the exact observed reset time", async () => {
  const input = await host();
  const reset = new Date("2030-01-01T00:00:00Z");
  await pauseKnowledgeProvider({
    ...input,
    reason: "quota",
    observationHash: `sha256:${"b".repeat(64)}`,
    resetAt: reset.toISOString(),
    now: new Date(reset.getTime() - 1_000),
  });
  await expect(
    acquireKnowledgeProviderAdmission({
      ...input,
      repositoryRoot: "/repo/a",
      now: () => new Date(reset.getTime() - 1),
    }),
  ).rejects.toMatchObject({ code: "knowledge_provider_paused" });
  const admitted = await acquireKnowledgeProviderAdmission({
    ...input,
    repositoryRoot: "/repo/a",
    now: () => reset,
  });
  expect(admitted).not.toBeNull();
  await admitted!.release();
});

it("does not let a paused provider's older waiter block another provider", async () => {
  const input = await host();
  const first = await acquireKnowledgeProviderAdmission({ ...input, repositoryRoot: "/repo/a" });
  const second = await acquireKnowledgeProviderAdmission({ ...input, repositoryRoot: "/repo/b" });
  expect(
    await acquireKnowledgeProviderAdmission({ ...input, repositoryRoot: "/repo/c" }),
  ).toBeNull();
  await pauseKnowledgeProvider({
    ...input,
    reason: "authentication",
    observationHash: `sha256:${"c".repeat(64)}`,
    resetAt: null,
  });
  await first!.release();
  const other = await acquireKnowledgeProviderAdmission({
    ...input,
    provider: "codex",
    repositoryRoot: "/repo/d",
  });
  expect(other).not.toBeNull();
  await second!.release();
  await other!.release();
});

it("atomically advances a due pause re-probe before another repository can claim it", async () => {
  const input = await host();
  const observed = new Date("2026-09-28T00:00:00.000Z");
  await pauseKnowledgeProvider({
    ...input,
    reason: "quota",
    observationHash: `sha256:${"d".repeat(64)}`,
    resetAt: null,
    now: observed,
  });
  const now = () => new Date(observed.getTime() + 60 * 60_000);
  const admitted = await acquireKnowledgeProviderAdmission({
    ...input,
    repositoryRoot: "/repo/a",
    purpose: "pause_reprobe",
    now,
  });
  expect(admitted).not.toBeNull();
  await expect(
    acquireKnowledgeProviderAdmission({
      ...input,
      repositoryRoot: "/repo/b",
      purpose: "pause_reprobe",
      now,
    }),
  ).rejects.toMatchObject({ code: "knowledge_provider_paused" });
  expect(await knowledgeProviderAdmissionState({ ...input, now: now() })).toMatchObject({
    paused: true,
    nextReprobeAt: new Date(observed.getTime() + 3 * 60 * 60_000).toISOString(),
  });
  await admitted!.release();
});

it("admits one foreground-share call at a time, the next as soon as the last ends (ADR-0810)", async () => {
  const input = await host();
  const start = new Date("2026-11-29T09:00:00.000Z").getTime();
  const at = (minutes: number) => () => new Date(start + minutes * 60_000);
  const live = { ...input, liveWorkPending: async () => true };
  const yielded = { code: "knowledge_foreground_yield" };
  const first = await acquireKnowledgeProviderAdmission({
    ...live,
    repositoryRoot: "/repo/a",
    now: at(0),
  });
  expect(first).not.toBeNull();
  expect(await knowledgeProviderAdmissionState({ ...input, now: new Date(start) })).toMatchObject({
    activeCalls: 1,
  });
  // Another repository's turn runs too: the share's one call is in flight, whoever asks.
  await expect(
    acquireKnowledgeProviderAdmission({ ...live, repositoryRoot: "/repo/b", now: at(1) }),
  ).rejects.toMatchObject(yielded);
  // Without a running turn, the host's ordinary limit still admits a second call beside it.
  const idle = await acquireKnowledgeProviderAdmission({
    ...input,
    repositoryRoot: "/repo/b",
    now: at(1),
  });
  expect(idle).not.toBeNull();
  // The first call ended, but another call is in flight: the share runs one call at a time.
  await first!.release();
  await expect(
    acquireKnowledgeProviderAdmission({ ...live, repositoryRoot: "/repo/a", now: at(2) }),
  ).rejects.toMatchObject(yielded);
  await idle!.release();
  // Nothing is in flight: the turn still runs, and the next call needs no interval behind the last.
  for (const minute of [2, 2, 3]) {
    const next = await acquireKnowledgeProviderAdmission({
      ...live,
      repositoryRoot: "/repo/a",
      now: at(minute),
    });
    expect(next).not.toBeNull();
    await next!.release();
  }
});

it("keeps a running turn from taking a share while the provider is paused", async () => {
  const input = await host();
  await pauseKnowledgeProvider({
    ...input,
    reason: "quota",
    observationHash: `sha256:${"e".repeat(64)}`,
    resetAt: null,
  });
  await expect(
    acquireKnowledgeProviderAdmission({
      ...input,
      repositoryRoot: "/repo/a",
      liveWorkPending: async () => true,
    }),
  ).rejects.toMatchObject({ code: "knowledge_provider_paused" });
  expect(await knowledgeProviderAdmissionState(input)).toMatchObject({ activeCalls: 0 });
});

it("reports a full host as capacity, never as a foreground yield", async () => {
  const input = await host();
  const first = await acquireKnowledgeProviderAdmission({ ...input, repositoryRoot: "/repo/a" });
  const second = await acquireKnowledgeProviderAdmission({ ...input, repositoryRoot: "/repo/b" });
  expect(
    await acquireKnowledgeProviderAdmission({ ...input, repositoryRoot: "/repo/c" }),
  ).toBeNull();
  await first!.release();
  await second!.release();
});

it("admits a new owner rule's placement calls outside the share's class order, one at a time, never while paused (ADR-0733)", async () => {
  const input = await host();
  const start = new Date("2026-12-06T09:00:00.000Z").getTime();
  const at = (minutes: number) => () => new Date(start + minutes * 60_000);
  const live = { ...input, liveWorkPending: async () => true };
  const yielded = { code: "knowledge_foreground_yield" };
  // Convergence waits for the share, so owner-turn work yields it.
  const capture = await acquireKnowledgeProviderAdmission({
    ...live,
    repositoryRoot: "/repo/b",
    shareClass: "owner_turns",
    now: at(0),
  });
  expect(capture).not.toBeNull();
  await expect(
    acquireKnowledgeProviderAdmission({
      ...live,
      repositoryRoot: "/repo/a",
      shareClass: "convergence",
      now: at(0),
    }),
  ).rejects.toMatchObject(yielded);
  await capture!.release();
  await expect(
    acquireKnowledgeProviderAdmission({
      ...live,
      repositoryRoot: "/repo/a",
      shareClass: "owner_turns",
      now: at(1),
    }),
  ).rejects.toMatchObject(yielded);
  // The proposal and its check of the captured rule skip the class order and take no grant.
  for (const minute of [1, 2]) {
    const placement = await acquireKnowledgeProviderAdmission({
      ...live,
      repositoryRoot: "/repo/a",
      purpose: "owner_rule_placement",
      now: at(minute),
    });
    expect(placement).not.toBeNull();
    await placement!.release();
  }
  expect(
    await knowledgeProviderAdmissionState({ ...input, now: new Date(start + 120_000) }),
  ).toMatchObject({ activeCalls: 0 });
  const grants = new DatabaseSync(resolve(input.directory, "admission.sqlite"));
  expect(
    grants
      .prepare("SELECT share_class, granted_at FROM foreground_share_classes ORDER BY share_class")
      .all(),
  ).toEqual([
    { share_class: "convergence", granted_at: null },
    { share_class: "owner_turns", granted_at: start },
  ]);
  grants.close();
  // One call at a time: another repository's idle call in flight holds a placement call.
  const other = await acquireKnowledgeProviderAdmission({
    ...input,
    repositoryRoot: "/repo/b",
    now: at(3),
  });
  await expect(
    acquireKnowledgeProviderAdmission({
      ...live,
      repositoryRoot: "/repo/a",
      purpose: "owner_rule_placement",
      now: at(3),
    }),
  ).rejects.toMatchObject(yielded);
  await other!.release();
  // A paused provider holds it too.
  await pauseKnowledgeProvider({
    ...input,
    reason: "quota",
    observationHash: `sha256:${"e".repeat(64)}`,
    resetAt: null,
  });
  await expect(
    acquireKnowledgeProviderAdmission({
      ...live,
      repositoryRoot: "/repo/a",
      purpose: "owner_rule_placement",
      now: at(4),
    }),
  ).rejects.toMatchObject({ code: "knowledge_provider_paused" });
});

// ADR-0745 admits a turn rejudgment this way; ADR-0755 admits a captured rule's cross-check and
// ADR-0787 an owner turn's assessment, and ADR-0930 a decision comparison alike.
it.each([
  "owner_rule_turn_rejudge",
  "owner_rule_cross_check",
  "owner_turn_assessment",
  "decision_comparison",
] as const)(
  "admits %s while a turn runs, outside the share, one at a time, never while paused",
  async (purpose) => {
    const input = await host();
    const start = new Date("2026-12-06T09:00:00.000Z").getTime();
    const at = (minutes: number) => () => new Date(start + minutes * 60_000);
    const live = { ...input, liveWorkPending: async () => true };
    const yielded = { code: "knowledge_foreground_yield" };
    const rejudge = (repositoryRoot: string, minute: number) =>
      acquireKnowledgeProviderAdmission({
        ...live,
        repositoryRoot,
        purpose,
        now: at(minute),
      });
    // With no call in flight, a judgment and its two checks run while the turn runs, and none of
    // them takes a class grant.
    for (const minute of [0, 1, 2]) {
      const call = await rejudge("/repo/a", minute);
      expect(call).not.toBeNull();
      await call!.release();
    }
    expect(
      await knowledgeProviderAdmissionState({ ...input, now: new Date(start + 120_000) }),
    ).toMatchObject({ activeCalls: 0 });
    // The running turn's own knowledge work still finds the share open.
    const capture = await acquireKnowledgeProviderAdmission({
      ...live,
      repositoryRoot: "/repo/a",
      now: at(3),
    });
    expect(capture).not.toBeNull();
    // One call at a time: the capture in flight holds the rejudgment, which leaves no waiting row.
    await expect(rejudge("/repo/b", 3)).rejects.toMatchObject(yielded);
    await capture!.release();
    // Once the capture ends, it runs.
    const spent = await rejudge("/repo/b", 4);
    expect(spent).not.toBeNull();
    await spent!.release();
    // A paused provider does.
    await pauseKnowledgeProvider({
      ...input,
      reason: "quota",
      observationHash: `sha256:${"f".repeat(64)}`,
      resetAt: null,
    });
    await expect(rejudge("/repo/a", 5)).rejects.toMatchObject({
      code: "knowledge_provider_paused",
    });
  },
);
