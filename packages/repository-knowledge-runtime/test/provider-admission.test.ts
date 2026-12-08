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
  await shared!.release();
  await expect(
    acquireKnowledgeProviderAdmission({
      ...input,
      repositoryRoot: "/repo/a",
      liveWorkPending: async () => true,
    }),
  ).rejects.toMatchObject({ code: "knowledge_foreground_yield" });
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

it("admits one foreground-share call at a time, at most one per share interval", async () => {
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
    foregroundShareNextAt: new Date(start + 15 * 60_000).toISOString(),
  });
  // Another repository's turn runs too: the share is spent, whoever asks.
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
  // The interval passed, but another call is in flight: the share runs one call at a time.
  await first!.release();
  await expect(
    acquireKnowledgeProviderAdmission({ ...live, repositoryRoot: "/repo/a", now: at(16) }),
  ).rejects.toMatchObject(yielded);
  await idle!.release();
  const second = await acquireKnowledgeProviderAdmission({
    ...live,
    repositoryRoot: "/repo/a",
    now: at(16),
  });
  expect(second).not.toBeNull();
  await second!.release();
  await expect(
    acquireKnowledgeProviderAdmission({ ...live, repositoryRoot: "/repo/a", now: at(30) }),
  ).rejects.toMatchObject(yielded);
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
  expect(await knowledgeProviderAdmissionState(input)).toMatchObject({
    foregroundShareNextAt: null,
  });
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

it("admits a new owner rule's placement calls outside the share's spacing, one at a time, never while paused (ADR-0733)", async () => {
  const input = await host();
  const start = new Date("2026-12-06T09:00:00.000Z").getTime();
  const at = (minutes: number) => () => new Date(start + minutes * 60_000);
  const live = { ...input, liveWorkPending: async () => true };
  const yielded = { code: "knowledge_foreground_yield" };
  // Capture spent the share a minute ago.
  const capture = await acquireKnowledgeProviderAdmission({
    ...live,
    repositoryRoot: "/repo/a",
    now: at(0),
  });
  expect(capture).not.toBeNull();
  await capture!.release();
  const spentUntil = new Date(start + 15 * 60_000).toISOString();
  await expect(
    acquireKnowledgeProviderAdmission({ ...live, repositoryRoot: "/repo/a", now: at(1) }),
  ).rejects.toMatchObject(yielded);
  // The proposal and its check of the captured rule are admitted, and the share stays as it was.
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
  ).toMatchObject({
    activeCalls: 0,
    foregroundShareNextAt: spentUntil,
  });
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
// ADR-0787 an owner turn's assessment alike.
it.each(["owner_rule_turn_rejudge", "owner_rule_cross_check", "owner_turn_assessment"] as const)(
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
    // With the share unspent, a judgment and its two checks run while the turn runs, and none of
    // them takes the share.
    for (const minute of [0, 1, 2]) {
      const call = await rejudge("/repo/a", minute);
      expect(call).not.toBeNull();
      await call!.release();
    }
    expect(
      await knowledgeProviderAdmissionState({ ...input, now: new Date(start + 120_000) }),
    ).toMatchObject({ activeCalls: 0, foregroundShareNextAt: null });
    // The running turn's own knowledge work still finds the share unspent.
    const capture = await acquireKnowledgeProviderAdmission({
      ...live,
      repositoryRoot: "/repo/a",
      now: at(3),
    });
    expect(capture).not.toBeNull();
    // One call at a time: the capture in flight holds the rejudgment, which leaves no waiting row.
    await expect(rejudge("/repo/b", 3)).rejects.toMatchObject(yielded);
    await capture!.release();
    // A spent share does not hold it.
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
