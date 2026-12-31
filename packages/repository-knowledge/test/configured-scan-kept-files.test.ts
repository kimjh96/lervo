import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan, defaultDecisionTaxonomy } from "@lervo/project";
import { afterEach, expect, it, vi } from "vitest";

import {
  applyKnowledgeInstructionBridgePlan,
  createDocumentMoveLineage,
  createKnowledgeInstructionBootstrapPlan,
  createKnowledgeInstructionBridgePlan,
  createKnowledgeMigrationPlan,
  createRepositoryLayoutMigrationPlan,
  documentDerivations,
  inspectConfiguredDocumentNormalization,
  inspectDurableInstructionCatalog,
  lintRepositoryKnowledge,
  scanConfiguredKeepingFiles,
  scanConfiguredRepositoryKnowledge,
  scanInstructionsKeepingFiles,
  sha256,
  snapshotConfiguredKeepingFiles,
  stableId,
  type DocumentDerivations,
  type RepositoryKnowledgeScan,
  type RepositorySourceUnitIdentity,
} from "../src/index.js";
import { extractDocumentReferences } from "../src/document-references.js";
import type { DocumentTextFactsReader } from "../src/document-text-facts.js";
import { preparationCachePath } from "../src/preparation-cache-file.js";
import { PreparationCacheStore } from "../src/preparation-cache-shards.js";
import {
  layoutReadsText,
  layoutTextReader,
} from "../src/repository-layout-source-classification.js";
import { readRepositoryFile } from "../src/scanner-file-source.js";
import { extractUnitsWithOutcome } from "../src/repository-source-units.js";

vi.mock("../src/scanner-file-source.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/scanner-file-source.js")>();
  return { ...original, readRepositoryFile: vi.fn(original.readRepositoryFile) };
});
vi.mock("../src/document-references.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/document-references.js")>();
  return { ...original, extractDocumentReferences: vi.fn(original.extractDocumentReferences) };
});
vi.mock("../src/repository-source-units.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/repository-source-units.js")>();
  return { ...original, extractUnitsWithOutcome: vi.fn(original.extractUnitsWithOutcome) };
});

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const files = {
  "AGENTS.md": "# Agents\n\nRead `docs/guide.md` first.\n",
  "CLAUDE.md": "# Claude\n\n@AGENTS.md\n",
  "docs/guide.md": "# Guide\n\nSee `src/main.ts`.\n",
  // Documents that their path keeps in place: each title and group follows from the text alone.
  "docs/specs/plan.md": "# Plan\n\nSee [the choice](../adr/0003-choose.md).\n",
  "docs/specs/korean.md": "# 계획\n",
  "docs/specs/untitled.md": "No heading.\n",
  "docs/specs/old.md": "# Old\n\nStatus: superseded\n",
  "docs/instructions/quality.md": "---\npaths:\n  - src/**\n---\n\n# Quality\n",
  "docs/notes.txt": "Plain notes.\n",
  ".agents/skills/check/SKILL.md": "---\nname: check\ndescription: Checks.\n---\n\n# Check\n",
  ".codex/agents/reviewer.toml": 'name = "reviewer"\n',
  ".agents/skills/check/scripts/run.mjs": "export const run = 1;\n",
  ".claude/rules/style.md": "# Style\n\nKeep lines short.\n",
  "src/main.ts": "export const answer = 42;\n",
  "src/other.ts": "export const other = 1;\n",
  "settings.json": '{ "value": 1 }\n',
  // Documents by their name whose folder gives them another kind; both have a broken link.
  "test/readme.md": "# Test\n\n[start](../src/missing.ts)\n",
  "schemas/about.md": "# About\n\n[gone](gone.md)\n",
};

/** A repository whose files were all written long enough ago for a stamp to prove a reading. */
async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-kept-scan-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_keptscan" }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  }
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
  return root;
}

/** What a lifecycle inspection asks of its one scan. */
async function answers(
  repositoryRoot: string,
  preparedScan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
  documentFacts?: DocumentTextFactsReader,
  derivations?: DocumentDerivations,
  recorded: Pick<
    Partial<Awaited<ReturnType<typeof scanConfiguredKeepingFiles>>>,
    "preparedConcepts" | "generations"
  > = {},
) {
  const facts = documentFacts === undefined ? {} : { documentFacts };
  const input = { repositoryRoot, preparedScan, documentFacts, derivations };
  return {
    bootstrap: await createKnowledgeInstructionBootstrapPlan({ repositoryRoot, preparedScan }),
    layout: await createRepositoryLayoutMigrationPlan({
      ...input,
      preparedConcepts: recorded.preparedConcepts,
      generatedPaths: recorded.generations?.paths,
    }),
    structural: await createKnowledgeMigrationPlan({ ...input, mode: "migrate" }),
    bridge: await createKnowledgeInstructionBridgePlan({
      ...input,
      preparedConcepts: recorded.preparedConcepts,
      provider: "claude",
    }),
    normalization: await inspectConfiguredDocumentNormalization({
      repositoryRoot,
      preparedScan,
      ...facts,
    }),
    lint: await lintRepositoryKnowledge(repositoryRoot, {
      preparedScan,
      ...facts,
      preparedConcepts: recorded.preparedConcepts,
      relationWeb: documentFacts === undefined ? "read" : "refresh",
    }),
  };
}

it("gives every plan and the lint what a scan that reads every file gives", async () => {
  const root = await repository();
  const same = async () => {
    const whole = await scanConfiguredRepositoryKnowledge(root);
    expect((await snapshotConfiguredKeepingFiles(root)).snapshotId).toBe(whole.scan.snapshotId);
    const { scan, documentFacts, ...recorded } = await scanConfiguredKeepingFiles(root);
    expect([scan.snapshotId, scan.contentSnapshotId]).toEqual([
      whole.scan.snapshotId,
      whole.scan.contentSnapshotId,
    ]);
    const value = await answers(root, scan, documentFacts, documentDerivations(), recorded);
    expect(value).toEqual(await answers(root, whole.scan));
    return { sources: scan.sources, layout: value.layout };
  };
  await same();
  const held = (await same()).sources
    .filter(({ content }) => content !== undefined)
    .map(({ path }) => path);
  expect(held).toEqual(
    expect.arrayContaining([
      "AGENTS.md",
      "docs/guide.md",
      "docs/instructions/quality.md",
      ".agents/skills/check/SKILL.md",
      ".codex/agents/reviewer.toml",
      ".claude/rules/style.md",
    ]),
  );
  for (const path of [
    "src/main.ts",
    "src/other.ts",
    "settings.json",
    "docs/specs/plan.md",
    "docs/specs/korean.md",
    "docs/specs/untitled.md",
    "docs/specs/old.md",
  ])
    expect(held).not.toContain(path);

  await writeFile(resolve(root, "src/main.ts"), "export const changed = 43;\n");
  await same();
  await writeFile(resolve(root, "docs/guide.md"), "# Guide\n\nSee `src/gone.ts`.\n");
  await same();
  await rm(resolve(root, "src/other.ts"));
  await same();
  await writeFile(resolve(root, "docs/specs/old.md"), "# Old, and in force again\n");
  await same();

  // A decision that moves, which a document left unread links to.
  await mkdir(resolve(root, "docs/adr"), { recursive: true });
  await writeFile(
    resolve(root, "docs/adr/0003-choose.md"),
    "---\nlervo:\n  decision:\n    route: development\n---\n\n# ADR-0003: Choose\n",
  );
  const { layout } = await same();
  expect(layout.moves.map(({ fromPath }) => fromPath)).toContain("docs/adr/0003-choose.md");
  expect(layout.referenceUpdates.map(({ path }) => path)).toContain("docs/specs/plan.md");
  await same();
});

/** What the plans and the lint say from kept readings, which must be what a whole scan gives. */
async function keptAnswers(root: string) {
  // The second scan leaves the text of an unchanged document unread.
  await scanConfiguredKeepingFiles(root);
  const { scan, documentFacts, ...recorded } = await scanConfiguredKeepingFiles(root);
  expect(scan.sources.some(({ contentRetention }) => contentRetention === "deferred")).toBe(true);
  const value = await answers(root, scan, documentFacts, documentDerivations(), recorded);
  const whole = await scanConfiguredRepositoryKnowledge(root);
  expect(value).toEqual(await answers(root, whole.scan));
  return value;
}

/** A repository whose Claude bridge is recorded and whose entrypoint links a decision. */
async function bridgedRepository(): Promise<string> {
  const root = await repository();
  execFileSync("git", ["-C", root, "init", "-q"]);
  await writeFile(resolve(root, ".gitignore"), ".lervo/state/\n");
  await writeFile(
    resolve(root, "AGENTS.md"),
    "# Agents\n\nRead [the choice](docs/adr/0003-choose.md) first.\n",
  );
  const plan = await createKnowledgeInstructionBridgePlan({
    repositoryRoot: root,
    provider: "claude",
  });
  await applyKnowledgeInstructionBridgePlan({
    plan,
    now: new Date(),
    recordApplied: () => undefined,
    approvedOperationId: plan.operationId,
    approvedHash: plan.approvalHash,
  });
  vi.setSystemTime(Date.now() + 60_000);
  return root;
}

it("rebinds a recorded bridge from kept readings when a move rewrites the entrypoint", async () => {
  const root = await bridgedRepository();
  await mkdir(resolve(root, "docs/adr"), { recursive: true });
  await writeFile(
    resolve(root, "docs/adr/0003-choose.md"),
    "---\nlervo:\n  decision:\n    route: development\n---\n\n# ADR-0003: Choose\n",
  );
  const { layout, bridge } = await keptAnswers(root);
  expect(layout.moves.map(({ fromPath }) => fromPath)).toContain("docs/adr/0003-choose.md");
  expect(layout.operations.map(({ path }) => path)).toContain(bridge.bridgeRecordPath);
});

it("takes back a recorded bridge from kept readings once Git ignores its target", async () => {
  const root = await bridgedRepository();
  await writeFile(resolve(root, ".gitignore"), ".lervo/state/\nCLAUDE.md\n");
  const { bridge } = await keptAnswers(root);
  expect(bridge.target.classification).toBe("git_ignored");
  expect(bridge.operations).toContainEqual(
    expect.objectContaining({ path: bridge.bridgeRecordPath, action: "delete" }),
  );
});

it("holds a decision below the decision root whose text may move it", async () => {
  const root = await repository();
  const routed = (title: string) =>
    `---\nlervo:\n  decision:\n    route: development\n---\n\n# ${title}\n`;
  const flat = "docs/decisions/0004-flat.md";
  // Placed under the default taxonomy's removed fallback route, so its lineage may place it again.
  const fallback = "docs/decisions/foundation/0008-doctor.md";
  const content = routed("ADR-0008: Doctor");
  const identity = { projectId: "prj_keptscan", path: "docs/adr/0008-doctor.md" };
  const units = [
    { unitKind: "file", locator: "file:/" },
    { unitKind: "markdown_section", locator: "heading:ADR-0008: Doctor" },
  ];
  const lineage = createDocumentMoveLineage({
    projectId: identity.projectId,
    operationId: stableId("kdocop", { fixture: "removed-fallback" }),
    fromPath: identity.path,
    toPath: fallback,
    identityPath: identity.path,
    sourceId: stableId("src", identity),
    sourceContentHash: sha256(content),
    sourceUnitIds: units.map((unit) =>
      stableId("unit", { ...identity, sourceKind: "documentation", ...unit }),
    ),
  });
  const written = [
    [flat, routed("ADR-0004: Flat")],
    [fallback, content],
    [lineage.file, lineage.content],
  ] as const;
  for (const [path, text] of written) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), text);
  }
  await scanConfiguredKeepingFiles(root);
  const { scan, documentFacts } = await scanConfiguredKeepingFiles(root);
  const { moves } = await createRepositoryLayoutMigrationPlan({
    repositoryRoot: root,
    preparedScan: scan,
    documentFacts,
  });
  expect(moves.map(({ fromPath }) => fromPath)).toEqual(expect.arrayContaining([flat, fallback]));
});

it("asks for the text of a decision in a legacy root that a document tree holds", () => {
  const legacyRoot = "docs/specs/decisions";
  const taxonomy = { ...defaultDecisionTaxonomy, legacyRoots: [legacyRoot] };
  expect(layoutReadsText(`${legacyRoot}/0004-flat.md`, taxonomy)).toBe(true);
  expect(layoutReadsText(`${legacyRoot}/notes.md`, taxonomy)).toBe(false);
});

it("asks for a text by its folder as by its own path", () => {
  const taxonomies = [
    defaultDecisionTaxonomy,
    { ...defaultDecisionTaxonomy, legacyRoots: ["docs/adr", "docs/specs/decisions", "adr"] },
  ];
  const folders = [
    ...["", "docs/", "docs/adr/", "docs/adr/old/", "adr/", "docs/specs/", "docs/specs/decisions/"],
    ...["docs/decisions/", "docs/decisions/foundation/", "docs/decisions/development/", "notes/"],
    ...["packages/a/README/", "packages/a/", ".claude/rules/", "a/.claude/skills/b/", ".github/"],
    ...["docs/product/", "docs/roadmap/", "docs/evidence/", "docs/instructions/", ".claude/"],
  ];
  const names = ["0001-choose.md", "note.md", "README.md", "AGENTS.md", "CHANGELOG.md", "main.ts"];
  for (const taxonomy of taxonomies)
    for (const order of [names, names.toReversed()]) {
      const readsText = layoutTextReader(taxonomy);
      for (const path of folders.flatMap((folder) => order.map((name) => `${folder}${name}`)))
        expect([path, readsText(path)]).toEqual([path, layoutReadsText(path, taxonomy)]);
    }
});

it("refuses a plan whose answer would follow from a text the scan left unread", async () => {
  const root = await repository();
  await scanConfiguredKeepingFiles(root);
  const { scan, documentFacts } = await scanConfiguredKeepingFiles(root);
  await expect(
    createKnowledgeMigrationPlan({
      repositoryRoot: root,
      preparedScan: scan,
      documentFacts: undefined,
    }),
  ).rejects.toThrow("and its facts were not given");
  const unread = {
    ...scan,
    sources: scan.sources.map((source) => {
      const { content: _content, ...named } = source;
      return source.path === "docs/guide.md"
        ? { ...named, contentRetention: "deferred" as const }
        : source;
    }),
  };
  await expect(
    createRepositoryLayoutMigrationPlan({
      repositoryRoot: root,
      preparedScan: unread,
      documentFacts,
    }),
  ).rejects.toThrow("The scan left docs/guide.md unread");
});

it("reads an unchanged document only when its place follows its text", async () => {
  const root = await repository();
  await scanConfiguredKeepingFiles(root);
  const read = async () => {
    vi.mocked(readRepositoryFile).mockClear();
    await scanConfiguredKeepingFiles(root);
    return vi
      .mocked(readRepositoryFile)
      .mock.calls.map(([, source]) => source.path)
      .filter((path) => path.startsWith("docs/specs/"));
  };
  expect(await read()).toEqual([]);
  await writeFile(resolve(root, "docs/specs/plan.md"), "# Another plan\n");
  expect(await read()).toEqual(["docs/specs/plan.md"]);
});

it("takes the references of a document only when it changed", async () => {
  const root = await repository();
  const inspected = async () => {
    vi.mocked(extractDocumentReferences).mockClear();
    const { scan, documentFacts } = await scanConfiguredKeepingFiles(root);
    await answers(root, scan, documentFacts);
    const paths = vi.mocked(extractDocumentReferences).mock.calls.map(([{ path }]) => path);
    return [...new Set(paths)].sort();
  };
  expect(await inspected()).toContain("test/readme.md");
  await writeFile(resolve(root, "src/main.ts"), "export const changed = 43;\n");
  expect(await inspected()).toEqual([]);
  await writeFile(resolve(root, "docs/guide.md"), "# Guide\n\nSee `src/gone.ts`.\n");
  expect(await inspected()).toEqual(["docs/guide.md"]);
});

it("reads no unchanged file for a snapshot ID, documents included", async () => {
  const root = await repository();
  await snapshotConfiguredKeepingFiles(root);
  const read = async () => {
    vi.mocked(readRepositoryFile).mockClear();
    await snapshotConfiguredKeepingFiles(root);
    return vi.mocked(readRepositoryFile).mock.calls.map(([, source]) => source.path);
  };
  expect(await read()).toEqual([]);
  await writeFile(resolve(root, "docs/guide.md"), "# Guide\n\nSee `src/gone.ts`.\n");
  expect(await read()).toEqual(["docs/guide.md"]);
});

it("names the instructions a whole scan names and reads no other unchanged file", async () => {
  const root = await repository();
  const instruction = "docs/instructions/commits.md";
  const instructions = ["AGENTS.md", instruction, "docs/instructions/quality.md"];
  await mkdir(dirname(resolve(root, instruction)), { recursive: true });
  await writeFile(resolve(root, instruction), "# Commits\n\nKeep each commit small.\n");
  const read = async () => {
    vi.mocked(readRepositoryFile).mockClear();
    const kept = inspectDurableInstructionCatalog(await scanInstructionsKeepingFiles(root));
    const paths = vi.mocked(readRepositoryFile).mock.calls.map(([, source]) => source.path);
    const whole = inspectDurableInstructionCatalog(await scanConfiguredRepositoryKnowledge(root));
    expect(kept).toEqual(whole);
    expect([...kept.fullTexts!.keys()]).toEqual(instructions);
    return paths.sort();
  };
  vi.setSystemTime(Date.now() + 60_000);
  await read();
  expect(await read()).toEqual(instructions);
  await writeFile(resolve(root, "src/main.ts"), "export const changed = 43;\n");
  expect(await read()).toEqual([...instructions, "src/main.ts"]);
  await writeFile(resolve(root, instruction), "# Commits\n\nName the reason in each commit.\n");
  expect(await read()).toEqual(instructions);
});

it("tells whether the bytes a snapshot ID names are still there", async () => {
  const root = await repository();
  const main = resolve(root, "src/main.ts");
  const policy = resolve(root, ".lervo/knowledge/policy.yaml");
  const first = await snapshotConfiguredKeepingFiles(root);
  expect(await first.stillHolds()).toBe(true);

  // Read while another content stood there, which is put back before anyone looks again.
  await writeFile(main, "export const between = 1;\n");
  const between = await snapshotConfiguredKeepingFiles(root);
  await writeFile(main, files["src/main.ts"]);
  expect(await between.stillHolds()).toBe(false);
  expect((await snapshotConfiguredKeepingFiles(root)).snapshotId).toBe(first.snapshotId);

  const kept = await readFile(policy, "utf8");
  await writeFile(policy, kept.replace(/^exclude:$/mu, 'exclude:\n  - "docs/**"'));
  const excluding = await snapshotConfiguredKeepingFiles(root);
  expect(excluding.snapshotId).not.toBe(first.snapshotId);
  await writeFile(policy, kept);
  expect(await excluding.stillHolds()).toBe(false);

  const readable = await snapshotConfiguredKeepingFiles(root);
  await writeFile(policy, "exclude: [\n");
  expect(await readable.stillHolds()).toBe(false);
  await writeFile(policy, kept);

  const before = await snapshotConfiguredKeepingFiles(root);
  await writeFile(resolve(root, "src/added.ts"), "export const added = 1;\n");
  expect(await before.stillHolds()).toBe(false);
});

it("reads and parses only the code file that changed", async () => {
  const root = await repository();
  await scanConfiguredKeepingFiles(root);
  const work = async () => {
    vi.mocked(readRepositoryFile).mockClear();
    vi.mocked(extractUnitsWithOutcome).mockClear();
    await scanConfiguredKeepingFiles(root);
    return {
      read: vi
        .mocked(readRepositoryFile)
        .mock.calls.map(([, source]) => source.path)
        .filter((path) => path.startsWith("src/")),
      parsed: vi.mocked(extractUnitsWithOutcome).mock.calls.length,
    };
  };
  expect(await work()).toEqual({ read: [], parsed: 0 });
  // Bytes no other test holds: this process extracts the same bytes once.
  await writeFile(resolve(root, "src/main.ts"), "export const parsedOnce = 1;\n");
  expect(await work()).toEqual({ read: ["src/main.ts"], parsed: 1 });
});

it("keeps the concept files that it read for the next scan", async () => {
  const root = await repository();
  const conceptId = `concept_${"a".repeat(24)}`;
  const path = `.lervo/state/knowledge/current/structural/concepts/aa/${conceptId}.yaml`;
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  const fields = ["schemaVersion: 1", `conceptId: ${conceptId}`, "title: Kept", "path: docs/a.md"];
  const concept = [...fields, "ownership: user", "sourceUnitVersionIds: []", ""].join("\n");
  await writeFile(resolve(root, path), concept);
  const written = Date.now();
  // Late enough after the write for the file's stamp to vouch for its bytes.
  const clock = vi.spyOn(Date, "now").mockImplementation(() => written + 60_000);
  try {
    const { preparedConcepts } = await scanConfiguredKeepingFiles(root);
    expect(preparedConcepts?.concepts.map(({ file }) => file)).toEqual([path]);
  } finally {
    clock.mockRestore();
  }
  const kept = await new PreparationCacheStore(root, Date.now).read("concept-files");
  expect(kept?.entries.map(([, value]) => (value as { file: string }).file)).toEqual([path]);
});

it("names a cache it could not store and still scans", async () => {
  const root = await repository();
  const directory = dirname(resolve(root, preparationCachePath("file-reads")));
  await rm(directory, { recursive: true, force: true });
  await mkdir(dirname(directory), { recursive: true });
  await writeFile(directory, "not a directory\n");
  const { scan, unstoredPreparationCaches } = await scanConfiguredKeepingFiles(root);
  expect(scan.sources.some(({ path }) => path === "src/main.ts")).toBe(true);
  expect(unstoredPreparationCaches.map(({ cache }) => cache).sort()).toEqual([
    "document-facts",
    "file-reads",
    "source-units",
  ]);
});
