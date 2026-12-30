import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it, vi } from "vitest";

import {
  createKnowledgeInstructionBootstrapPlan,
  createKnowledgeInstructionBridgePlan,
  createKnowledgeMigrationPlan,
  createRepositoryLayoutMigrationPlan,
  inspectConfiguredDocumentNormalization,
  inspectDurableInstructionCatalog,
  lintRepositoryKnowledge,
  scanConfiguredKeepingFiles,
  scanConfiguredRepositoryKnowledge,
  scanInstructionsKeepingFiles,
  snapshotConfiguredKeepingFiles,
  type RepositoryKnowledgeScan,
  type RepositorySourceUnitIdentity,
} from "../src/index.js";
import { extractDocumentReferences } from "../src/document-references.js";
import type { DocumentTextFactsReader } from "../src/document-text-facts.js";
import { preparationCachePath } from "../src/preparation-cache-file.js";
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
) {
  const input = { repositoryRoot, preparedScan };
  const facts = documentFacts === undefined ? {} : { documentFacts };
  return {
    bootstrap: await createKnowledgeInstructionBootstrapPlan(input),
    layout: await createRepositoryLayoutMigrationPlan(input),
    structural: await createKnowledgeMigrationPlan({ ...input, mode: "migrate" }),
    bridge: await createKnowledgeInstructionBridgePlan({ ...input, provider: "claude" }),
    normalization: await inspectConfiguredDocumentNormalization({ ...input, ...facts }),
    lint: await lintRepositoryKnowledge(repositoryRoot, {
      preparedScan,
      ...facts,
      relationWeb: documentFacts === undefined ? "read" : "refresh",
    }),
  };
}

it("gives every plan and the lint what a scan that reads every file gives", async () => {
  const root = await repository();
  const same = async () => {
    const whole = await scanConfiguredRepositoryKnowledge(root);
    expect((await snapshotConfiguredKeepingFiles(root)).snapshotId).toBe(whole.scan.snapshotId);
    const { scan, documentFacts } = await scanConfiguredKeepingFiles(root);
    expect([scan.snapshotId, scan.contentSnapshotId]).toEqual([
      whole.scan.snapshotId,
      whole.scan.contentSnapshotId,
    ]);
    expect(await answers(root, scan, documentFacts)).toEqual(await answers(root, whole.scan));
    return scan;
  };
  await same();
  const held = (await same()).sources
    .filter(({ content }) => content !== undefined)
    .map(({ path }) => path);
  expect(held).toEqual(
    expect.arrayContaining([
      "AGENTS.md",
      "docs/guide.md",
      "docs/notes.txt",
      ".agents/skills/check/SKILL.md",
      ".codex/agents/reviewer.toml",
      ".claude/rules/style.md",
      "test/readme.md",
      "schemas/about.md",
    ]),
  );
  for (const path of ["src/main.ts", "src/other.ts", "settings.json"])
    expect(held).not.toContain(path);

  await writeFile(resolve(root, "src/main.ts"), "export const changed = 43;\n");
  await same();
  await writeFile(resolve(root, "docs/guide.md"), "# Guide\n\nSee `src/gone.ts`.\n");
  await same();
  await rm(resolve(root, "src/other.ts"));
  await same();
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
  await mkdir(dirname(resolve(root, instruction)), { recursive: true });
  await writeFile(resolve(root, instruction), "# Commits\n\nKeep each commit small.\n");
  const read = async () => {
    vi.mocked(readRepositoryFile).mockClear();
    const kept = inspectDurableInstructionCatalog(await scanInstructionsKeepingFiles(root));
    const paths = vi.mocked(readRepositoryFile).mock.calls.map(([, source]) => source.path);
    const whole = inspectDurableInstructionCatalog(await scanConfiguredRepositoryKnowledge(root));
    expect(kept).toEqual(whole);
    expect([...kept.fullTexts!.keys()]).toEqual(["AGENTS.md", instruction]);
    return paths.sort();
  };
  vi.setSystemTime(Date.now() + 60_000);
  await read();
  expect(await read()).toEqual(["AGENTS.md", instruction]);
  await writeFile(resolve(root, "src/main.ts"), "export const changed = 43;\n");
  expect(await read()).toEqual(["AGENTS.md", instruction, "src/main.ts"]);
  await writeFile(resolve(root, instruction), "# Commits\n\nName the reason in each commit.\n");
  expect(await read()).toEqual(["AGENTS.md", instruction]);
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
  await writeFile(resolve(root, "src/main.ts"), "export const changed = 43;\n");
  expect(await work()).toEqual({ read: ["src/main.ts"], parsed: 1 });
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
