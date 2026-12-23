import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  RepositoryKnowledgeQueryIndex,
  type RepositoryKnowledgeQueryRanker,
  type RepositoryKnowledgeRankerEntry,
} from "../src/index.js";
import { preparedKnowledgeEntry } from "../src/prepared-entry.js";
import type { PreparedKnowledgeEntry } from "../src/query-evaluation.js";
import { rankedDocuments } from "../src/ranked-documents.js";
import type { StoredConcept } from "../src/store-reader.js";

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A stamp vouches for its bytes only once they are older than the racy window. */
function pastRacyWindow() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(vi.getRealSystemTime() + 5_000);
}

async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-projection-key-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_projectionkey" }));
  await mkdir(resolve(root, "docs/specifications"), { recursive: true });
  await writeFile(resolve(root, "README.md"), "# Repository\n\nCobaltkey readiness.\n");
  await writeFile(
    resolve(root, "docs/specifications/runtime.md"),
    "# Runtime\n\nKeep cobaltkey observable.\n",
  );
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root }),
    new Date("2026-12-01T00:00:00Z"),
    () => undefined,
  );
  return root;
}

/** Prepares with reuse and returns the entries the ranker was given, by path. */
async function rankerEntries(root: string): Promise<Map<string, RepositoryKnowledgeRankerEntry>> {
  let given: readonly RepositoryKnowledgeRankerEntry[] = [];
  const ranker: RepositoryKnowledgeQueryRanker = {
    prepare(entries) {
      given = entries;
      return { engine: { id: "fixture", version: 1 }, adapterBuildId: "fixture", rank: () => [] };
    },
  };
  await RepositoryKnowledgeQueryIndex.prepare({
    repositoryRoot: root,
    preparationCache: "reuse",
    ranker,
  });
  return new Map(given.map((entry) => [entry.path, entry]));
}

function projected(entry: RepositoryKnowledgeRankerEntry) {
  return JSON.stringify([entry.title, entry.path, entry.labels, entry.text]);
}

describe("ranker projection keys", () => {
  it("determine an entry's search text from its content hash and claims", () => {
    const concept = { conceptId: "cpt_a", title: "A", path: "a.md", ownership: "user" };
    const judgment = {
      title: "A",
      freshness: "current",
      assurance: "unreviewed",
      historical: false,
      claims: "A claim.",
    } as const;
    const entry = (contentHash: string, claims: string) =>
      preparedKnowledgeEntry(
        { concept: concept as StoredConcept, content: "Body.", contentHash, byteCount: 5 },
        { ...judgment, claims },
      );
    expect(entry("sha256:a", "A claim.").searchKey).toBe(entry("sha256:a", "A claim.").searchKey);
    expect(entry("sha256:b", "A claim.").searchKey).not.toBe(
      entry("sha256:a", "A claim.").searchKey,
    );
    expect(entry("sha256:a", "Another claim.").searchKey).not.toBe(
      entry("sha256:a", "A claim.").searchKey,
    );
  });

  it("move with each part the ranker reads: search key, title, path, and every label", () => {
    const base: PreparedKnowledgeEntry = {
      hit: {
        conceptId: "cpt_a",
        title: "A",
        path: "a.md",
        ownership: "user",
        assurance: "unreviewed",
        freshness: "current",
        contentHash: `sha256:${"a".repeat(64)}`,
        byteCount: 5,
      },
      searchText: "Body.",
      searchKey: "key-a",
      historical: false,
    };
    const key = (entry: PreparedKnowledgeEntry) => rankedDocuments([entry])[0]!.projectionKey;
    expect(key({ ...base, searchText: "Not read." })).toBe(key(base));
    expect(key({ ...base, hit: { ...base.hit, conceptId: "cpt_b" } })).toBe(key(base));
    for (const changed of [
      { ...base, searchKey: "key-b" },
      { ...base, hit: { ...base.hit, title: "B" } },
      { ...base, hit: { ...base.hit, path: "b.md" } },
      { ...base, hit: { ...base.hit, ownership: "lervo_generated" as const } },
      { ...base, hit: { ...base.hit, assurance: "human_reviewed" as const } },
      { ...base, hit: { ...base.hit, freshness: "stale" as const } },
      { ...base, historical: true },
    ]) {
      expect(key(changed)).not.toBe(key(base));
    }
  });

  it("stay equal across fresh and reused preparations and move only with what changed", async () => {
    const root = await repository();
    pastRacyWindow();
    const fresh = await rankerEntries(root);
    const reused = await rankerEntries(root);
    expect(fresh.size).toBeGreaterThan(1);
    for (const [path, entry] of fresh) {
      expect(entry.projectionKey).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(reused.get(path)?.projectionKey).toBe(entry.projectionKey);
    }
    const entries = [...fresh.values()];
    for (const left of entries) {
      for (const right of entries) {
        expect(left.projectionKey === right.projectionKey).toBe(
          projected(left) === projected(right),
        );
      }
    }

    await writeFile(resolve(root, "README.md"), "# Repository\n\nCobaltkey readiness, edited.\n");
    pastRacyWindow();
    const edited = await rankerEntries(root);
    for (const [path, entry] of fresh) {
      const after = edited.get(path)!;
      expect(after.projectionKey === entry.projectionKey).toBe(
        projected(after) === projected(entry),
      );
    }
    expect(edited.get("README.md")!.projectionKey).not.toBe(fresh.get("README.md")!.projectionKey);
  });
});
