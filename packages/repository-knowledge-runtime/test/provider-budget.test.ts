import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import type { OutboxStore } from "@lervo/storage-contract";
import { sha256 } from "@lervo/repository-knowledge";
import { reserveConvergenceProviderCall } from "../src/provider-budget.js";

it("retains spent reservations across reopen and never prunes an unresolved batch", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-budget-"));
  const input = {
    repositoryRoot: root,
    obligationId: `kconv_${"a".repeat(24)}`,
    batchId: "exact-first-batch",
    maximumCalls: 2,
    events: { get: () => null } as unknown as OutboxStore,
  };
  try {
    expect(await reserveConvergenceProviderCall(input)).toBe(1);
    expect(await reserveConvergenceProviderCall(input)).toBe(2);
    await expect(reserveConvergenceProviderCall(input)).rejects.toMatchObject({
      code: "normalization_budget_exceeded",
    });
    const db = new DatabaseSync(
      resolve(root, ".lervo/state/knowledge/convergence-budgets.sqlite"),
      { readOnly: true },
    );
    try {
      expect(db.prepare("SELECT calls,obligation_id FROM budgets").all()).toEqual([
        { calls: 2, obligation_id: input.obligationId },
      ]);
    } finally {
      db.close();
    }
    expect(await reserveConvergenceProviderCall({ ...input, batchId: "exact-second-batch" })).toBe(
      1,
    );
    await expect(reserveConvergenceProviderCall(input)).rejects.toMatchObject({
      code: "normalization_budget_exceeded",
    });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

it("gives a batch that earlier logic exhausted one fresh budget under new logic", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-budget-"));
  const input = {
    repositoryRoot: root,
    obligationId: `kconv_${"b".repeat(24)}`,
    batchId: "exhausted-batch",
    maximumCalls: 3,
    events: { get: () => null } as unknown as OutboxStore,
  };
  try {
    // Prepare the store, then record the batch as exhausted under a key without the current logic.
    expect(await reserveConvergenceProviderCall({ ...input, batchId: "other-batch" })).toBe(1);
    const db = new DatabaseSync(resolve(root, ".lervo/state/knowledge/convergence-budgets.sqlite"));
    try {
      db.prepare("INSERT INTO budgets(batch_hash,calls,obligation_id) VALUES(?,?,?)").run(
        sha256(input.batchId),
        3,
        input.obligationId,
      );
    } finally {
      db.close();
    }
    expect(await reserveConvergenceProviderCall(input)).toBe(1);
    expect(await reserveConvergenceProviderCall(input)).toBe(2);
    expect(await reserveConvergenceProviderCall(input)).toBe(3);
    await expect(reserveConvergenceProviderCall(input)).rejects.toMatchObject({
      code: "normalization_budget_exceeded",
    });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

it("closes a windowed batch's spend after its window, and starts one for a batch spent before windows", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-budget-"));
  const start = new Date("2026-12-16T00:00:00.000Z");
  const at = (milliseconds: number) => new Date(start.getTime() + milliseconds);
  const input = {
    repositoryRoot: root,
    obligationId: `sha256:${"d".repeat(64)}`,
    batchId: "provider-cli-admission:windowed",
    maximumCalls: 2,
    windowMs: 1000,
    events: { get: () => null } as unknown as OutboxStore,
  };
  const path = resolve(root, ".lervo/state/knowledge/convergence-budgets.sqlite");
  try {
    expect(await reserveConvergenceProviderCall({ ...input, now: at(0) })).toBe(1);
    expect(await reserveConvergenceProviderCall({ ...input, now: at(500) })).toBe(2);
    await expect(reserveConvergenceProviderCall({ ...input, now: at(999) })).rejects.toMatchObject({
      code: "normalization_budget_exceeded",
    });
    expect(await reserveConvergenceProviderCall({ ...input, now: at(1000) })).toBe(1);

    // A row spent before windows existed has no close; exhausting it again starts its window.
    const db = new DatabaseSync(path);
    try {
      db.prepare("UPDATE budgets SET calls=2, closes_at=NULL").run();
    } finally {
      db.close();
    }
    await expect(reserveConvergenceProviderCall({ ...input, now: at(2000) })).rejects.toMatchObject(
      { code: "normalization_budget_exceeded" },
    );
    await expect(reserveConvergenceProviderCall({ ...input, now: at(2999) })).rejects.toMatchObject(
      { code: "normalization_budget_exceeded" },
    );
    expect(await reserveConvergenceProviderCall({ ...input, now: at(3000) })).toBe(1);

    // A batch without a window keeps its spend.
    const { windowMs: _window, ...exact } = input;
    const unwindowed = { ...exact, batchId: "exact-batch" };
    expect(await reserveConvergenceProviderCall({ ...unwindowed, now: at(0) })).toBe(1);
    expect(await reserveConvergenceProviderCall({ ...unwindowed, now: at(365 * 86_400_000) })).toBe(
      2,
    );
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

it("gives a window to a windowed obligation's rows spent under an earlier evaluation logic", async () => {
  // pli_ea91861f: rows of an earlier logic are never read by batch again, so the obligation's
  // windowed reservation dates them, and they close with its window instead of staying forever.
  const root = await mkdtemp(resolve(tmpdir(), "lervo-budget-"));
  const start = new Date("2026-12-16T00:00:00.000Z");
  const at = (milliseconds: number) => new Date(start.getTime() + milliseconds);
  const obligationId = `sha256:${"e".repeat(64)}`;
  const input = {
    repositoryRoot: root,
    obligationId,
    batchId: "provider-cli-admission:earlier-logic",
    maximumCalls: 2,
    windowMs: 1000,
    events: { get: () => null } as unknown as OutboxStore,
  };
  const path = resolve(root, ".lervo/state/knowledge/convergence-budgets.sqlite");
  const rows = () => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return db.prepare("SELECT batch_hash,closes_at FROM budgets ORDER BY batch_hash").all() as {
        batch_hash: string;
        closes_at: number | null;
      }[];
    } finally {
      db.close();
    }
  };
  try {
    expect(await reserveConvergenceProviderCall({ ...input, now: at(0) })).toBe(1);
    const db = new DatabaseSync(path);
    try {
      db.prepare(
        "INSERT INTO budgets(batch_hash,calls,obligation_id,closes_at) VALUES(?,?,?,NULL),(?,?,?,NULL)",
      ).run(sha256("earlier logic"), 2, obligationId, sha256("other obligation"), 2, "kconv_other");
    } finally {
      db.close();
    }
    expect(await reserveConvergenceProviderCall({ ...input, now: at(100) })).toBe(2);
    expect(rows()).toEqual(
      expect.arrayContaining([
        { batch_hash: sha256("earlier logic"), closes_at: start.getTime() + 1100 },
        { batch_hash: sha256("other obligation"), closes_at: null },
      ]),
    );
    expect(await reserveConvergenceProviderCall({ ...input, now: at(1100) })).toBe(1);
    expect(rows().map((row) => row.batch_hash)).not.toContain(sha256("earlier logic"));
    expect(rows().map((row) => row.batch_hash)).toContain(sha256("other obligation"));
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
