import {
  access,
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan, lervoRelativePaths } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  RepositoryKnowledgeQueryIndex,
} from "../src/index.js";
import * as impact from "../src/impact.js";
import * as preparationBuild from "../src/preparation-build.js";
import { supplementalEvidenceUnit } from "../src/repository-source-units.js";
import * as storeReader from "../src/store-reader.js";
import type { StoredClaim } from "../src/store-reader.js";
import { supplementalRepositorySource } from "../src/supplemental-evidence-source.js";
import type { RepositorySupplementalSource } from "../src/types.js";

const cacheDirectory = ".lervo/state/knowledge/indexes/query-preparation";
const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/**
 * A stamp vouches for its bytes only once they are older than the racy window, so the clock the
 * preparation reads is moved past it instead of waiting.
 */
function pastRacyWindow() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(vi.getRealSystemTime() + 5_000);
}

async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-prepared-corpus-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_preparedcorpus" }));
  await mkdir(resolve(root, "docs/specifications"), { recursive: true });
  await writeFile(resolve(root, "README.md"), "# Repository\n\nCobaltcorpus readiness.\n");
  await writeFile(
    resolve(root, "docs/specifications/runtime.md"),
    "# Runtime\n\nKeep cobaltcorpus observable.\n",
  );
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root }),
    new Date("2026-12-01T00:00:00Z"),
    () => undefined,
  );
  return root;
}

function eventSource(name: string) {
  return {
    path: `@event/${name}`,
    kind: "execution_event",
    classification: "ordinary",
    content: `{"eventId":"${name}"}\n`,
    origin: "execution_event_store",
    unitKind: "event",
    locator: `event:${name}`,
    title: name,
    adapter: "lervo.event-store",
  } satisfies RepositorySupplementalSource;
}

const queries = ["cobaltcorpus", "runtime observable", "qzxvnjkqzvnmqjkx"];

async function answers(
  root: string,
  preparationCache: "reuse" | "disabled",
  options: Partial<Parameters<typeof RepositoryKnowledgeQueryIndex.prepare>[0]> = {},
) {
  const index = await RepositoryKnowledgeQueryIndex.prepare({
    ...options,
    repositoryRoot: root,
    preparationCache,
  });
  return queries.map((query) => index.query({ query }));
}

/** Prepares with reuse and reports whether the corpus was prepared again or reused. */
async function prepared(
  root: string,
  options: Partial<Parameters<typeof RepositoryKnowledgeQueryIndex.prepare>[0]> = {},
) {
  const analyze = vi.spyOn(impact, "analyzeRepositoryKnowledgeImpact");
  const concepts = vi.spyOn(storeReader, "loadStoredConcepts");
  analyze.mockClear();
  concepts.mockClear();
  const results = await answers(root, "reuse", options);
  pastRacyWindow();
  const expected = await answers(root, "disabled", options);
  const fresh = analyze.mock.calls.length > 1 || concepts.mock.calls.length > 1;
  return { results, expected, reused: !fresh };
}

async function firstFile(directory: string): Promise<string> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isFile()) return path;
    if (entry.isDirectory()) return firstFile(path);
  }
  throw new Error(`${directory} holds no file.`);
}

describe("prepared corpus reuse (ADR-0837)", () => {
  it("reuses the corpus of an unchanged repository and answers the same", async () => {
    const root = await repository();
    pastRacyWindow();
    const first = await prepared(root);
    expect(first.reused).toBe(false);
    expect(first.results).toEqual(first.expected);
    const second = await prepared(root);
    expect(second.reused).toBe(true);
    expect(second.results).toEqual(second.expected);
    expect(second.results[0]!.hits.map((hit) => hit.path)).toContain("README.md");
  });

  it.each([
    {
      change: "a repository file edited in place with its size and modification time kept",
      apply: async (root: string) => {
        const path = resolve(root, "README.md");
        const before = await stat(path);
        await writeFile(path, "# Repository\n\nCobaltcorpus readyness.\n");
        await utimes(path, before.atime, before.mtime);
      },
    },
    {
      change: "a new repository document",
      apply: (root: string) =>
        writeFile(resolve(root, "docs/specifications/added.md"), "# Added\n\nCobaltcorpus.\n"),
    },
    {
      change: "a stored structural concept",
      apply: async (root: string) =>
        appendFile(
          await firstFile(resolve(root, lervoRelativePaths.knowledgeStructuralConcepts)),
          "\n",
        ),
    },
    {
      // Generated publications are left out of the walk, so only the query's own reads see them.
      change: "a generated publication the walk does not read",
      apply: (root: string) =>
        appendFile(resolve(root, "docs/knowledge/index.md"), "\nCobaltcorpus appendix.\n"),
    },
    {
      change: "a new file under .lervo/knowledge",
      apply: (root: string) => writeFile(resolve(root, ".lervo/knowledge/notes.txt"), "notes\n"),
    },
  ])("prepares the corpus again after $change", async ({ apply }) => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    expect((await prepared(root)).reused).toBe(true);
    await apply(root);
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.reused).toBe(false);
    expect(after.results).toEqual(after.expected);
    expect((await prepared(root)).reused).toBe(true);
  });

  // ADR-0840: the evidence window moves with every tool call, so it is not a scan input.
  it("keeps the corpus across evidence windows that no claim cites, but not another build", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    const windowed = await prepared(root, { supplementalSources: [eventSource("evt_corpus")] });
    expect(windowed.reused).toBe(true);
    expect(windowed.results).toEqual(windowed.expected);
    expect((await prepared(root)).reused).toBe(true);
    // Only the build differs from the corpus stored last.
    vi.spyOn(preparationBuild, "queryPreparationBuild").mockResolvedValue("sha256:another-build");
    const rebuilt = await prepared(root);
    expect(rebuilt.reused).toBe(false);
    expect(rebuilt.results).toEqual(rebuilt.expected);
    expect((await prepared(root)).reused).toBe(true);
  });

  it("prepares the corpus again once the window no longer holds what a claim cites", async () => {
    const root = await repository();
    const cited = eventSource("evt_cited");
    const unit = supplementalEvidenceUnit(
      "prj_preparedcorpus",
      supplementalRepositorySource("prj_preparedcorpus", cited),
      cited,
    );
    vi.spyOn(storeReader, "loadStoredClaims").mockResolvedValue([
      {
        file: ".lervo/knowledge/claims/claim_cited.json",
        value: {
          claimId: "claim_cited",
          conceptId: "concept_cited",
          evidenceUnitVersionIds: [unit.unitVersionId],
          evidenceUnitIds: [unit.unitId],
        } as StoredClaim,
      },
    ]);
    const impactOf = vi.spyOn(impact, "analyzeRepositoryKnowledgeImpact");
    // The cited claim's freshness in the last preparation with reuse and the one without.
    const claimed = () =>
      Promise.all(
        impactOf.mock.results
          .slice(-2)
          .map(
            async (result) =>
              (await result.value).items.find(
                (item: { subjectId: string }) => item.subjectId === "claim_cited",
              )?.freshness,
          ),
      );
    pastRacyWindow();
    await prepared(root, { supplementalSources: [cited] });
    expect(await claimed()).toEqual(["current", "current"]);
    const kept = await prepared(root, {
      supplementalSources: [cited, eventSource("evt_later")],
    });
    expect(kept.reused).toBe(true);
    expect(kept.results).toEqual(kept.expected);

    const moved = await prepared(root, { supplementalSources: [eventSource("evt_later")] });

    expect(moved.reused).toBe(false);
    expect(moved.results).toEqual(moved.expected);
    expect(await claimed()).toEqual(["stale", "stale"]);
    expect((await prepared(root, { supplementalSources: [eventSource("evt_later")] })).reused).toBe(
      true,
    );
  });

  it("reuses a corpus prepared without a window only for a query whose window holds nothing it asked", async () => {
    const root = await repository();
    const cited = eventSource("evt_cited");
    const unit = supplementalEvidenceUnit(
      "prj_preparedcorpus",
      supplementalRepositorySource("prj_preparedcorpus", cited),
      cited,
    );
    const index = await RepositoryKnowledgeQueryIndex.prepare({
      repositoryRoot: root,
      preparationCache: "disabled",
    });
    const readme = index
      .query({ query: "cobaltcorpus" })
      .hits.find((hit) => hit.path === "README.md");
    // A claim on an answered concept, so its freshness shows in the answers themselves.
    vi.spyOn(storeReader, "loadStoredClaims").mockResolvedValue([
      {
        file: ".lervo/knowledge/claims/claim_cited.json",
        value: {
          claimId: "claim_cited",
          conceptId: readme!.conceptId,
          evidenceUnitVersionIds: [unit.unitVersionId],
          evidenceUnitIds: [unit.unitId],
        } as StoredClaim,
      },
    ]);
    const freshness = (results: Awaited<ReturnType<typeof answers>>) =>
      results[0]!.hits.find((hit) => hit.path === "README.md")?.freshness;
    pastRacyWindow();

    const bare = await prepared(root);
    expect(freshness(bare.results)).toBe("stale");
    expect((await prepared(root, { supplementalSources: [eventSource("evt_later")] })).reused).toBe(
      true,
    );
    const windowed = await prepared(root, { supplementalSources: [cited] });

    expect(windowed.reused).toBe(false);
    expect(windowed.results).toEqual(windowed.expected);
    expect(freshness(windowed.results)).toBe("current");
    const windowless = await prepared(root);
    expect(windowless.reused).toBe(false);
    expect(windowless.results).toEqual(windowless.expected);
    expect(freshness(windowless.results)).toBe("stale");
  });

  it("records no corpus while a file read is still within the racy window", async () => {
    const root = await repository();
    await answers(root, "reuse");
    await expect(access(resolve(root, cacheDirectory, "corpus-witness.cache"))).rejects.toThrow();
    pastRacyWindow();
    expect((await prepared(root)).reused).toBe(false);
    await expect(
      access(resolve(root, cacheDirectory, "corpus-witness.cache")),
    ).resolves.toBeUndefined();
  });

  it("records no corpus while a file that only the scan reads is within the racy window", async () => {
    const root = await repository();
    pastRacyWindow();
    await writeFile(resolve(root, "notes.txt"), "notes\n");
    const now = new Date(Date.now());
    await utimes(resolve(root, "notes.txt"), now, now);
    await answers(root, "reuse");
    await expect(access(resolve(root, cacheDirectory, "corpus-witness.cache"))).rejects.toThrow();
    const long = new Date("2020-01-01T00:00:00Z");
    await utimes(resolve(root, "notes.txt"), long, long);
    pastRacyWindow();
    await answers(root, "reuse");
    await expect(
      access(resolve(root, cacheDirectory, "corpus-witness.cache")),
    ).resolves.toBeUndefined();
  });

  it("records no corpus while a stored knowledge read is within the racy window", async () => {
    const root = await repository();
    pastRacyWindow();
    // Only the query's own reads stamp files under .lervo/knowledge; the walk does not.
    const notes = resolve(root, ".lervo/knowledge/notes.txt");
    await writeFile(notes, "notes\n");
    const now = new Date(Date.now());
    await utimes(notes, now, now);
    await answers(root, "reuse");
    await expect(access(resolve(root, cacheDirectory, "corpus-witness.cache"))).rejects.toThrow();
    const long = new Date("2020-01-01T00:00:00Z");
    await utimes(notes, long, long);
    pastRacyWindow();
    await answers(root, "reuse");
    await expect(
      access(resolve(root, cacheDirectory, "corpus-witness.cache")),
    ).resolves.toBeUndefined();
  });

  it("prepares the corpus again when a stored entry is lost", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    await rm(resolve(root, cacheDirectory, "corpus.shards"), { recursive: true });
    const after = await prepared(root);
    expect(after.reused).toBe(false);
    expect(after.results).toEqual(after.expected);
    expect((await prepared(root)).reused).toBe(true);
  });
});
