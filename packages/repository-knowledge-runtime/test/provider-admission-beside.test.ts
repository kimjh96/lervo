import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { openSqliteDatabase } from "@lervo/sqlite-connection";
import { afterEach, expect, it, vi } from "vitest";

import {
  AGENT_MEMORY_CANON_PURPOSE,
  DECISION_COMPARISON_PURPOSE,
  type BesideCyclesPurpose,
} from "../src/foreground-share.js";
import {
  acquireKnowledgeProviderAdmission,
  knowledgeProviderAdmissionState,
  pauseKnowledgeProvider,
} from "../src/provider-admission.js";

vi.mock("@lervo/sqlite-connection", { spy: true });

// ADR-0973, ADR-1065: the check of agents' memory and the comparison of decision records call the
// provider only into a gap, and are counted by none of the calls that turns and cycles make.

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function host() {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-admission-beside-"));
  directories.push(directory);
  const input = { directory, provider: "claude" as const, liveWorkPending: async () => false };
  return {
    input,
    cycle: (repositoryRoot: string) =>
      acquireKnowledgeProviderAdmission({ ...input, repositoryRoot }),
    beside: (repositoryRoot: string, purpose: BesideCyclesPurpose = "agent_memory_canon") =>
      acquireKnowledgeProviderAdmission({ ...input, repositoryRoot, purpose }),
    rows() {
      const db = new DatabaseSync(resolve(directory, "admission.sqlite"), { readOnly: true });
      try {
        return db.prepare("SELECT purpose, nonce FROM requests").all();
      } finally {
        db.close();
      }
    },
  };
}

const yields = { code: "knowledge_foreground_yield" };

it("runs only while no other background call does, and leaves no waiting row when refused", async () => {
  const h = await host();
  const cycle = await h.cycle("/repo/a");
  await expect(h.beside("/repo/a")).rejects.toMatchObject(yields);
  await expect(h.beside("/repo/b")).rejects.toMatchObject(yields);
  expect(h.rows()).toHaveLength(1);
  await cycle!.release();
  const beside = await h.beside("/repo/a");
  // One at a time on the host, whichever repository asks.
  await expect(h.beside("/repo/b")).rejects.toMatchObject(yields);
  await beside!.release();
  expect(h.rows()).toEqual([]);
});

it("takes no slot from the calls of cycles, of its own repository or another", async () => {
  const h = await host();
  const beside = await h.beside("/repo/a");
  expect(await knowledgeProviderAdmissionState(h.input)).toMatchObject({ activeCalls: 0 });
  const own = await h.cycle("/repo/a");
  const other = await h.cycle("/repo/b");
  expect(own).not.toBeNull();
  expect(other).not.toBeNull();
  await beside!.release();
  expect(await knowledgeProviderAdmissionState(h.input)).toMatchObject({ activeCalls: 2 });
  await own!.release();
  await other!.release();
});

it.each([AGENT_MEMORY_CANON_PURPOSE, DECISION_COMPARISON_PURPOSE] as const)(
  "runs %s only into a gap, under its own name",
  async (purpose) => {
    const h = await host();
    const cycle = await h.cycle("/repo/a");
    await expect(h.beside("/repo/b", purpose)).rejects.toMatchObject(yields);
    await cycle!.release();
    const beside = await h.beside("/repo/b", purpose);
    expect(h.rows()).toMatchObject([{ purpose }]);
    expect(await knowledgeProviderAdmissionState(h.input)).toMatchObject({ activeCalls: 0 });
    // Counted by neither: a cycle still gets its call.
    const during = await h.cycle("/repo/a");
    expect(during).not.toBeNull();
    await during!.release();
    await beside!.release();
    expect(h.rows()).toEqual([]);
  },
);

it("runs one beside call at a time, also when one repository asks for two purposes", async () => {
  const h = await host();
  for (const [first, second] of [
    ["agent_memory_canon", "decision_comparison"],
    ["decision_comparison", "agent_memory_canon"],
  ] as const) {
    const running = await h.beside("/repo/a", first);
    await expect(h.beside("/repo/a", second)).rejects.toMatchObject(yields);
    // The refusal leaves the running call's row alone.
    expect(h.rows()).toMatchObject([{ purpose: first }]);
    await running!.release();
    const next = await h.beside("/repo/a", second);
    await next!.release();
  }
});

it("takes no slot from the one call a running turn leaves", async () => {
  const h = await host();
  const beside = await h.beside("/repo/a");
  const shared = await acquireKnowledgeProviderAdmission({
    ...h.input,
    repositoryRoot: "/repo/b",
    liveWorkPending: async () => true,
  });
  expect(shared).not.toBeNull();
  await shared!.release();
  await beside!.release();
});

it("does not run while its provider is paused", async () => {
  const h = await host();
  await pauseKnowledgeProvider({
    ...h.input,
    reason: "quota",
    observationHash: `sha256:${"a".repeat(64)}`,
    resetAt: null,
  });
  await expect(h.beside("/repo/a")).rejects.toMatchObject({ code: "knowledge_provider_paused" });
  expect(h.rows()).toEqual([]);
});

// Nothing drops a live process's row but its own release: one that gave up on a locked database
// would stop the check on the whole host, and its repository's calls, until the process ends.
it("ends a call whose release found the database locked, once the lock is gone", async () => {
  const h = await host();
  const beside = await h.beside("/repo/a");
  const holder = new DatabaseSync(resolve(h.input.directory, "admission.sqlite"));
  holder.exec("BEGIN IMMEDIATE");
  // Not thrown: it would take the place of the answer the call received.
  await beside!.release();
  holder.exec("ROLLBACK");
  holder.close();
  expect(h.rows()).toHaveLength(1);
  await vi.waitFor(() => expect(h.rows()).toEqual([]), { timeout: 8_000, interval: 200 });
  const next = await h.beside("/repo/b");
  await next!.release();
}, 20_000);

it("tries a release again until the lock is gone, and never waits for the lock itself", async () => {
  const h = await host();
  const beside = await h.beside("/repo/a");
  const holder = new DatabaseSync(resolve(h.input.directory, "admission.sqlite"));
  holder.exec("BEGIN IMMEDIATE");
  const opens = vi.mocked(openSqliteDatabase);
  opens.mockClear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await beside!.release();
    const retries = () => opens.mock.calls.slice(1);
    for (const tried of [1, 2, 3]) {
      await vi.runOnlyPendingTimersAsync();
      await vi.waitFor(() => expect(retries()).toHaveLength(tried));
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
    }
    // A statement that waits for the lock blocks the event loop of every repository.
    expect(retries().map(([, options]) => options?.busyTimeoutMs)).toEqual([0, 0, 0]);
    expect(h.rows()).toHaveLength(1);
    holder.exec("ROLLBACK");
    await vi.runOnlyPendingTimersAsync();
    await vi.waitFor(() => expect(h.rows()).toEqual([]));
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
    holder.close();
  }
}, 20_000);

it("throws any other failure of a release under its own name, and still ends the call", async () => {
  const h = await host();
  const cycle = await h.cycle("/repo/a");
  const path = resolve(h.input.directory, "admission.sqlite");
  const refuse = new DatabaseSync(path);
  refuse.exec(
    "CREATE TRIGGER refuse BEFORE DELETE ON requests BEGIN SELECT RAISE(ROLLBACK, 'refused'); END",
  );
  await expect(cycle!.release()).rejects.toThrow("refused");
  refuse.exec("DROP TRIGGER refuse");
  refuse.close();
  await vi.waitFor(() => expect(h.rows()).toEqual([]), { timeout: 8_000, interval: 200 });
}, 20_000);
