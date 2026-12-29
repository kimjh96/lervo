import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import {
  relocateRepositoryKnowledgeScanSource,
  relocateRepositoryKnowledgeScanSources,
  scanDigest,
  upsertRepositoryKnowledgeScanSource,
  upsertRepositoryKnowledgeScanSources,
} from "../src/scan-transforms.js";
import { compareScanPaths } from "../src/scan-priority.js";
import { SourceUnitCache } from "../src/source-unit-cache.js";
import { scanWithUnitCache, unitIdentities } from "./source-unit-cache-scan.js";
import {
  repositoryDocumentScanPriority,
  structuralMigrationCandidate,
} from "../src/document-layout.js";
import { defaultDecisionTaxonomy } from "@lervo/project";

import {
  assertCompleteRepositoryKnowledgeScan,
  defaultRepositoryKnowledgePolicy,
  scanRepositoryKnowledge,
} from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(paths: string[]): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-scan-budget-"));
  roots.push(root);
  for (const path of paths) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(
      resolve(root, path),
      (path.endsWith(".ts") ? "export {};\n" : "# Source\n").padEnd(64),
    );
  }
  return root;
}

function scan(root: string, maxTotalBytes: number, maxFiles = 20_000, maxFileBytes = 1024) {
  return scanRepositoryKnowledge({
    repositoryRoot: root,
    projectId: "prj_scanbudgetfixture",
    policy: {
      ...defaultRepositoryKnowledgePolicy,
      limits: { maxTotalBytes, maxFiles, maxFileBytes },
    },
    observeRevision: async () => ({ status: "unavailable", reason: "git_head_unavailable" }),
  });
}

const priorityPaths = [
  "z/AGENTS.md",
  ".agents/skills/example/SKILL.md",
  "docs/specifications/z.md",
  "a-research.md",
  "src/z.ts",
];
const classes = [
  "instructions",
  "portable_skills",
  "canonical_documents",
  "other_documents",
  "source_and_configuration",
];

function retainedPaths(result: Awaited<ReturnType<typeof scan>>): string[] {
  return result.sources
    .filter((source) => source.status === "included" && source.content !== undefined)
    .map((source) => source.path)
    .sort();
}

describe("priority scan byte admission", () => {
  it.each([1, 2, 3, 4])(
    "retains the first %i retention classes before lower classes and observes the rest",
    async (count) => {
      const root = await repository([...priorityPaths].reverse());
      const result = await scan(root, count * 64);
      expect(result.coverage).toBe(count === 4 ? "complete" : "partial");
      const unretained = {
        count: 5 - count,
        bytes: (5 - count) * 64,
        classes: classes.slice(count),
      };
      expect(result.skippedForBudget).toEqual(unretained);
      expect(result.retention).toEqual({ observedOnly: unretained });
      expect(retainedPaths(result)).toEqual(priorityPaths.slice(0, count).sort());
      for (const path of priorityPaths.slice(count)) {
        const source = result.sources.find((item) => item.path === path);
        expect(source).toMatchObject({
          path,
          byteCount: 64,
          status: "included",
          contentRetention: "observed_only",
          contentHash: expect.stringMatching(/^sha256:/u),
        });
        expect(source).not.toHaveProperty("content");
        expect(source).not.toHaveProperty("reason");
      }
      expect(result.inventoryCoverage).toMatchObject({
        complete: count === 4,
        included: 5,
        includedBytes: 5 * 64,
      });
    },
  );

  it("preserves instruction surfaces and portable resources when research overflows", async () => {
    const root = await repository([
      "AGENTS.md",
      "CLAUDE.md",
      "docs/instructions/rule.md",
      ".agents/skills/example/SKILL.md",
      ".agents/skills/example/resource.txt",
      "docs/research/large.md",
    ]);
    const result = await scan(root, 5 * 64);
    expect(result.sources.filter((source) => source.status === "included")).toHaveLength(6);
    expect(retainedPaths(result)).not.toContain("docs/research/large.md");
    expect(retainedPaths(result)).toHaveLength(5);
    expect(result.coverage).toBe("partial");
    expect(result.skippedForBudget).toEqual({ count: 1, bytes: 64, classes: ["other_documents"] });
  });

  it("is identical across repeated runs and file creation orders, using locale-neutral paths", async () => {
    const paths = ["docs/research/ä.md", "docs/research/a.md", "docs/research/Z.md"];
    const first = await repository(paths);
    const second = await repository([...paths].reverse());
    const result = await scan(first, 64);
    expect(await scan(first, 64)).toEqual(result);
    expect(await scan(second, 64)).toEqual(result);
    expect(retainedPaths(result)).toEqual(["docs/research/Z.md"]);
  });

  it("continues with a later small file after a candidate does not fit", async () => {
    const root = await repository(["docs/research/a.md", "docs/research/b.md"]);
    await writeFile(resolve(root, "docs/research/a.md"), "x".repeat(80));
    const result = await scan(root, 64);
    expect(result.sources.find((source) => source.path.endsWith("b.md"))?.content).toBeDefined();
    expect(result.sources.find((source) => source.path.endsWith("a.md"))?.contentRetention).toBe(
      "observed_only",
    );
    expect(result.skippedForBudget).toMatchObject({ count: 1, bytes: 80 });
  });

  it("reports complete coverage at the exact budget and keeps the per-file limit independent", async () => {
    const root = await repository(["AGENTS.md", "oversize.md"]);
    await writeFile(resolve(root, "oversize.md"), "x".repeat(65));
    const result = await scan(root, 64, 2, 64);
    expect(result.coverage).toBe("complete");
    expect(result.skippedForBudget).toEqual({ count: 0, bytes: 0, classes: [] });
    expect(result.sources.find((source) => source.path === "oversize.md")).toMatchObject({
      status: "unsupported",
      reason: "file_size_limit",
      byteCount: 65,
    });
  });

  it("uses the declared documentation root rather than hardcoded docs paths", async () => {
    const root = await repository(["manual/specifications/runtime.md", "manual/research/notes.md"]);
    await mkdir(resolve(root, ".lervo/knowledge"), { recursive: true });
    await writeFile(
      resolve(root, ".lervo/knowledge/document-layout.yaml"),
      JSON.stringify({
        ...defaultDecisionTaxonomy,
        decisionRoot: "manual/decisions",
      }),
    );
    const result = await scan(root, 64);
    expect(
      result.sources.find((source) => source.path === "manual/specifications/runtime.md")?.content,
    ).toBeDefined();
    expect(
      result.sources.find((source) => source.path === "manual/research/notes.md")?.contentRetention,
    ).toBe("observed_only");
  });

  it("charges revision metadata and supplemental evidence, but never text-less opaque skill resources", async () => {
    const root = await repository(["AGENTS.md"]);
    await mkdir(resolve(root, ".agents/skills/example"), { recursive: true });
    await writeFile(resolve(root, ".agents/skills/example/image.png"), Buffer.alloc(64));
    const run = (maxTotalBytes: number) =>
      scanRepositoryKnowledge({
        repositoryRoot: root,
        projectId: "prj_scanbudgetfixture",
        policy: {
          ...defaultRepositoryKnowledgePolicy,
          limits: { maxFiles: 3, maxFileBytes: 64, maxTotalBytes },
        },
        observeRevision: async () => ({ status: "observed", content: "a".repeat(40) + "\n" }),
        supplementalSources: [
          {
            path: "@event/evt_budgetfixture",
            kind: "execution_event",
            unitKind: "event",
            classification: "ordinary",
            content: "evidence",
            adapter: "fixture.event",
            locator: "event",
            title: "Event",
            origin: "execution_event_store",
          },
        ],
      });
    // 64 (AGENTS.md) + 41 (revision) + 8 (evidence) fit 128; the 64-byte image keeps no text.
    const roomy = await run(128);
    expect(roomy.sources.find((source) => source.path.endsWith("image.png"))).toMatchObject({
      status: "included",
      reason: "opaque_portable_skill_resource",
      byteCount: 64,
    });
    expect(roomy.sources.some((source) => source.contentRetention === "observed_only")).toBe(false);
    expect(roomy.coverage).toBe("complete");
    expect(roomy.inventoryCoverage.includedBytes).toBe(177);

    // At 100 bytes the revision no longer fits; the smaller evidence still does.
    const tight = await run(100);
    const observed = tight.sources.filter((source) => source.contentRetention === "observed_only");
    expect(observed.map((source) => source.kind)).toEqual(["revision_metadata"]);
    expect(
      observed.every((source) => source.content === undefined && source.contentHash !== null),
    ).toBe(true);
    // Its single whole-source unit survives without the text.
    expect(tight.units.map((unit) => unit.unitKind)).toEqual(expect.arrayContaining(["revision"]));
    expect(tight.skippedForBudget).toEqual({ count: 1, bytes: 41, classes: ["other_documents"] });
    expect(tight.coverage).toBe("partial");
  });

  it("still stops on maxFiles even when none of the bytes would fit", async () => {
    const root = await repository(["a.md", "b.md"]);
    await expect(scan(root, 1, 1)).rejects.toMatchObject({
      code: "knowledge_source_limit_exceeded",
    });
  });

  it("refuses currency and writes only compact private skipped-class evidence", async () => {
    const root = await repository(priorityPaths);
    const result = await scan(root, 64);
    expect(() => assertCompleteRepositoryKnowledgeScan(root, result)).toThrow(
      expect.objectContaining({ code: "knowledge_source_limit_exceeded" }),
    );
    const evidence = JSON.parse(
      await readFile(resolve(root, ".lervo/state/knowledge/scan-budget-stop.json"), "utf8"),
    );
    expect(evidence).toEqual({
      schemaVersion: 1,
      code: "knowledge_source_limit_exceeded",
      skippedForBudget: result.skippedForBudget,
    });
    expect(JSON.stringify(evidence)).not.toContain("a-research.md");
  });
});

it("does not charge extension-certain binaries or mark them as budget skips", async () => {
  const root = await repository(["AGENTS.md", "image.png"]);
  const result = await scan(root, 64);
  expect(result.coverage).toBe("complete");
  expect(result.inventoryCoverage.includedBytes).toBe(64);
  expect(result.skippedForBudget.count).toBe(0);
  expect(result.sources.find((source) => source.path === "image.png")).toMatchObject({
    status: "unsupported",
    reason: "binary_file",
    contentHash: null,
  });
});

it("matches a virtual update to a real rescan without changing legacy result ordering", async () => {
  const root = await repository(["docs/research/Z.md", "docs/research/a.md", "docs/research/ä.md"]);
  const before = await scan(root, 1024);
  const path = "docs/research/Z.md";
  const content = "# Updated\n\nExact replacement bytes.\n";
  const virtual = upsertRepositoryKnowledgeScanSource({ scan: before, path, content });
  await writeFile(resolve(root, path), content);
  const real = await scan(root, 1024);
  expect(real.sources.map((source) => source.path)).toEqual(
    before.sources.map((source) => source.path).sort((a, b) => a.localeCompare(b)),
  );
  expect(virtual.snapshotId).toBe(real.snapshotId);
  expect(virtual.contentSnapshotId).toBe(real.contentSnapshotId);
  expect(scanDigest(virtual)).toBe(scanDigest(real));
});

it("distinguishes a metadata-only budget skip even when the content digest matches", async () => {
  const root = await repository(["AGENTS.md"]);
  const input = {
    repositoryRoot: root,
    projectId: "prj_scanbudgetfixture",
    observeRevision: async () => ({ status: "observed" as const, content: "a".repeat(40) + "\n" }),
  };
  const complete = await scanRepositoryKnowledge({
    ...input,
    policy: {
      ...defaultRepositoryKnowledgePolicy,
      limits: { maxFiles: 10, maxFileBytes: 1024, maxTotalBytes: 105 },
    },
  });
  const partial = await scanRepositoryKnowledge({
    ...input,
    policy: {
      ...defaultRepositoryKnowledgePolicy,
      limits: { maxFiles: 10, maxFileBytes: 1024, maxTotalBytes: 64 },
    },
  });
  expect(complete.coverage).toBe("complete");
  expect(partial.coverage).toBe("partial");
  expect(partial.contentSnapshotId).toBe(complete.contentSnapshotId);
  expect(partial.snapshotId).not.toBe(complete.snapshotId);
  expect(scanDigest(partial)).not.toBe(scanDigest(complete));
  expect(() => assertCompleteRepositoryKnowledgeScan(root, partial)).toThrow(
    expect.objectContaining({ code: "knowledge_source_limit_exceeded" }),
  );
});

it("recomputes admission after a partial scan with a warm source-unit cache", async () => {
  const root = await repository(["AGENTS.md", "docs/research/large.md"]);
  const policy = {
    ...defaultRepositoryKnowledgePolicy,
    limits: { maxFiles: 10, maxFileBytes: 1024, maxTotalBytes: 100 },
  };
  const input = {
    repositoryRoot: root,
    projectId: "prj_scanbudgetfixture",
    policy,
    observeRevision: async () => ({
      status: "unavailable" as const,
      reason: "git_head_unavailable" as const,
    }),
  };
  const cache = new SourceUnitCache();
  const partial = await scanWithUnitCache(input, cache);
  expect(partial.coverage).toBe("partial");
  const warm = new SourceUnitCache(cache.snapshot());
  await writeFile(resolve(root, "docs/research/large.md"), "# Now fits\n");
  const complete = await scanWithUnitCache(input, warm);
  expect(complete.coverage).toBe("complete");
  expect(complete.skippedForBudget.count).toBe(0);
  expect(warm.statistics.reusedSources).toBeGreaterThan(0);
  expect(unitIdentities(complete)).toEqual(unitIdentities(await scanRepositoryKnowledge(input)));
});

it("shares canonical route recognition and prioritizes a role under research", () => {
  const taxonomy = {
    ...defaultDecisionTaxonomy,
    routes: [
      {
        id: "runtime",
        path: "runtime",
        priority: 100,
        description: "Runtime contracts and decisions.",
      },
    ],
    documentPolicy: {
      ...defaultDecisionTaxonomy.documentPolicy,
      roles: [
        {
          ...defaultDecisionTaxonomy.documentPolicy.roles[0]!,
          roleId: "publication_index",
          path: "docs/research/index.md",
        },
      ],
    },
  };
  expect(structuralMigrationCandidate("docs/runtime/contract.md", taxonomy)).toBe(false);
  expect(repositoryDocumentScanPriority("docs/runtime/contract.md", taxonomy)).toBe(
    "canonical_documents",
  );
  expect(repositoryDocumentScanPriority("docs/research/index.md", taxonomy)).toBe(
    "canonical_documents",
  );
  expect(repositoryDocumentScanPriority("docs/research/notes.md", taxonomy)).toBe(
    "other_documents",
  );
});

it("gives a priority to what is below a tree, not to the tree or a name that begins like it", () => {
  const priority = (path: string, decisionRoot = "docs/decisions") =>
    repositoryDocumentScanPriority(path, { ...defaultDecisionTaxonomy, decisionRoot });
  expect(priority("docs/specs/a.md")).toBe("canonical_documents");
  expect(priority("docs/specs/a/b.md")).toBe("canonical_documents");
  expect(priority("docs/decisions/a.md")).toBe("canonical_documents");
  for (const path of [
    "docs/specs",
    "docs/specsx/a.md",
    "docs/spec",
    "docsx/specs/a.md",
    "specs/a.md",
  ])
    expect(priority(path), path).toBeNull();
  expect(priority("a/b/specs/a.md", "a/b/decisions")).toBe("canonical_documents");
  expect(priority("a/specs/a.md", "a/b/decisions")).toBeNull();
});

it("orders budget admission by Unicode code point, including astral paths", () => {
  expect(compareScanPaths("a.md", "a.md")).toBe(0);
  expect(compareScanPaths("docs/\uE000.md", "docs/\u{10000}.md")).toBeLessThan(0);
  expect(compareScanPaths("docs/a.md", "docs/Z.md")).toBeGreaterThan(0);
  const points = (path: string) => Array.from(path, (point) => point.codePointAt(0)!);
  const parts = ["", "a", "b", "\uE000", "\uFFFF", "\u{10000}", "\u{10001}", "\u{1F600}"];
  const paths = parts.flatMap((one) => parts.flatMap((two) => parts.map((end) => one + two + end)));
  for (const left of paths)
    for (const right of paths) {
      const [one, two] = [points(left), points(right)];
      const at = one.findIndex((point, index) => point !== two[index]);
      const expected =
        at === -1 ? one.length - two.length : at >= two.length ? 1 : one[at]! - two[at]!;
      if (Math.sign(compareScanPaths(left, right)) !== Math.sign(expected))
        expect.fail(`${JSON.stringify(left)} against ${JSON.stringify(right)}`);
    }
});

it("projects a batch of replacements and moves exactly as one at a time", async () => {
  const root = await repository(["docs/a.md", "docs/b.md", "docs/c.md", "src/main.ts"]);
  const before = await scan(root, 4096);
  const changes = [
    { path: "docs/a.md", content: "# A\n\nRewritten.\n" },
    { path: "docs/c.md", content: "# C\n\nRewritten too.\n" },
    { path: "docs/new.md", content: "# New\n" },
  ];
  const sequential = changes.reduce(
    (current, change) => upsertRepositoryKnowledgeScanSource({ scan: current, ...change }),
    before,
  );
  const batched = upsertRepositoryKnowledgeScanSources(before, changes);
  expect(batched).toEqual(sequential);
  expect(scanDigest(batched)).toBe(scanDigest(sequential));
  const moves = [
    { fromPath: "docs/a.md", toPath: "docs/moved/a.md" },
    { fromPath: "docs/b.md", toPath: "docs/moved/b.md" },
  ];
  const movedOneByOne = moves.reduce(
    (current, move) => relocateRepositoryKnowledgeScanSource({ scan: current, ...move }),
    sequential,
  );
  const movedTogether = relocateRepositoryKnowledgeScanSources(batched, moves);
  expect(movedTogether).toEqual(movedOneByOne);
  expect(movedTogether.snapshotId).not.toBe(batched.snapshotId);
  // Nothing changed, so the same scan comes back and no snapshot identity is computed again.
  expect(upsertRepositoryKnowledgeScanSources(before, [])).toBe(before);
  expect(relocateRepositoryKnowledgeScanSources(before, [])).toBe(before);
});
