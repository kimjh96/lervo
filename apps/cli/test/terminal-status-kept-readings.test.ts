import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import type { CapturedRepositorySnapshot } from "@lervo/orchestrator";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import {
  createRepositoryLayoutMigrationPlan,
  inspectConfiguredDocumentNormalization,
  lintRepositoryKnowledge,
  type UnstoredPreparationCache,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { runCli } from "../src/main.js";
import { readRecordedKnowledgeLifecycle } from "../src/terminal-knowledge-lifecycle-cache.js";
import {
  inspectTerminalRepositoryKnowledge,
  recordRepositoryKnowledgeLifecycle,
} from "../src/terminal-knowledge-lifecycle-inspection.js";
import { captureTerminalRepositorySnapshot } from "../src/terminal-repository-snapshot.js";
import { noEvidence } from "./no-evidence.js";

vi.mock("@lervo/repository-knowledge", async (importOriginal) => {
  const original = await importOriginal<typeof import("@lervo/repository-knowledge")>();
  return {
    ...original,
    createRepositoryLayoutMigrationPlan: vi.fn(original.createRepositoryLayoutMigrationPlan),
    inspectConfiguredDocumentNormalization: vi.fn(original.inspectConfiguredDocumentNormalization),
    lintRepositoryKnowledge: vi.fn(original.lintRepositoryKnowledge),
  };
});

const relationWeb = ".lervo/state/relation-web.sqlite";
const preparation = ".lervo/state/knowledge/indexes/query-preparation";
const lifecycle = ".lervo/state/terminal-integration/knowledge-lifecycle-cache.json";
const keptCaches = [
  "file-reads",
  "source-units",
  "document-facts",
  "author-histories",
  "document-revisions",
];
const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-status-kept-"));
  roots.push(root);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_statuskept" }));
  await mkdir(resolve(root, "docs"));
  await writeFile(resolve(root, "docs/guide.md"), "# Guide\n\n[Gone](missing.md)\n");
  await writeFile(resolve(root, "main.ts"), "export const value = true;\n");
  execFileSync("git", ["add", "-A"], { cwd: root });
  const identity = ["-c", "user.name=Developer", "-c", "user.email=author@example.com"];
  execFileSync("git", [...identity, "commit", "-qm", "docs: start"], { cwd: root });
  return root;
}

it("inspects from kept readings what an inspection that keeps nothing finds", async () => {
  const root = await repository();
  const inspect = async (
    keepReadings?: (unstored: readonly UnstoredPreparationCache[]) => void,
  ) => {
    await rm(resolve(root, lifecycle), { force: true });
    const repository = await captureTerminalRepositorySnapshot(root);
    return inspectTerminalRepositoryKnowledge({
      root,
      repository,
      evidence: noEvidence(root),
      keepReadings,
    });
  };
  const whole = await inspect();
  await expect(access(resolve(root, preparation))).rejects.toThrow();

  const unstored: UnstoredPreparationCache[] = [];
  const keep = (caches: readonly UnstoredPreparationCache[]) => unstored.push(...caches);
  expect(await inspect(keep)).toEqual(whole);
  for (const cache of keptCaches) await access(resolve(root, preparation, `${cache}.cache`));
  expect(await inspect(keep)).toEqual(whole);

  await writeFile(resolve(root, "main.ts"), "export const other = 1;\n");
  expect(await inspect(keep)).toEqual(await inspect());
  expect(unstored).toEqual([]);
}, 60_000);

it("asks Git who changed each document only while no history is kept", async () => {
  const root = await repository();
  const bin = await mkdtemp(resolve(tmpdir(), "lervo-status-git-"));
  roots.push(bin);
  const calls = resolve(bin, "calls.log");
  const git = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();
  await writeFile(resolve(bin, "git"), `#!/bin/sh\necho "$*" >> '${calls}'\nexec '${git}' "$@"\n`, {
    mode: 0o755,
  });
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  const histories = async (content: string) => {
    await writeFile(resolve(root, "main.ts"), content);
    await writeFile(calls, "");
    const repository = await captureTerminalRepositorySnapshot(root);
    await inspectTerminalRepositoryKnowledge({
      root,
      repository,
      evidence: noEvidence(root),
      keepReadings: () => undefined,
    });
    return (await readFile(calls, "utf8")).split("\n").filter((call) => /\blog\b/u.test(call));
  };
  expect((await histories("export const first = 1;\n")).length).toBeGreaterThan(0);
  expect(await histories("export const second = 2;\n")).toEqual([]);
}, 60_000);

it("records in the background from kept readings what a whole inspection finds", async () => {
  const root = await repository();
  const inspectWhole = async (repository: CapturedRepositorySnapshot) => {
    await rm(resolve(root, lifecycle), { force: true });
    return inspectTerminalRepositoryKnowledge({
      root,
      repository,
      evidence: noEvidence(root),
    });
  };
  const unstored: UnstoredPreparationCache[] = [];
  for (const [path, content] of [
    ["main.ts", "export const value = 1;\n"],
    ["main.ts", "export const value = 2;\n"],
    ["docs/guide.md", "# Guide\n\n[Gone](missing.md) and [too](absent.md)\n"],
  ] as const) {
    await writeFile(resolve(root, path), content);
    const captured = await captureTerminalRepositorySnapshot(root);
    const { revision } = captured;
    const whole = await inspectWhole(captured);
    await rm(resolve(root, lifecycle));
    expect(
      await recordRepositoryKnowledgeLifecycle(root, revision, (caches) =>
        unstored.push(...caches),
      ),
    ).toBe("recorded");
    const { issues, advisories } = (await readRecordedKnowledgeLifecycle({
      root,
      repository: captured,
    }))!;
    expect({ issues, advisories }).toEqual(whole);
  }
  for (const cache of keptCaches) await access(resolve(root, preparation, `${cache}.cache`));
  expect(unstored).toEqual([]);
}, 60_000);

it("judges documents by their kept facts and the stored web, and tells when the web is not stored", async () => {
  const root = await repository();
  const inspect = async () => {
    const unstored: UnstoredPreparationCache[] = [];
    await rm(resolve(root, lifecycle), { force: true });
    const repository = await captureTerminalRepositorySnapshot(root);
    const found = await inspectTerminalRepositoryKnowledge({
      root,
      repository,
      evidence: noEvidence(root),
      keepReadings: (caches) => unstored.push(...caches),
    });
    return { found, unstored };
  };
  const stored = await inspect();
  expect(stored.unstored).toEqual([]);
  await access(resolve(root, relationWeb));
  // The same findings come from the texts, only later: what each step was handed tells them apart.
  const documentFacts = expect.any(Function) as never;
  const preparedConcepts = { concepts: [], contentHashes: expect.any(Map) as never };
  expect(vi.mocked(lintRepositoryKnowledge)).toHaveBeenLastCalledWith(
    root,
    expect.objectContaining({ documentFacts, preparedConcepts, relationWeb: "refresh" }),
  );
  expect(vi.mocked(inspectConfiguredDocumentNormalization)).toHaveBeenLastCalledWith(
    expect.objectContaining({ documentFacts }),
  );
  expect(vi.mocked(createRepositoryLayoutMigrationPlan)).toHaveBeenLastCalledWith(
    expect.objectContaining({
      documentFacts,
      preparedConcepts,
      generatedPaths: expect.any(Set) as never,
      derivations: expect.anything() as never,
    }),
  );

  await rm(resolve(root, relationWeb));
  await mkdir(resolve(root, relationWeb, "in-the-way"), { recursive: true });
  const unstored = await inspect();
  expect(unstored.found).toEqual(stored.found);
  expect(unstored.unstored).toMatchObject([
    { cache: "relation-web", code: "preparation_cache_write_failed" },
  ]);
}, 60_000);

it("names on the error output each cache a status could not store", async () => {
  const root = await repository();
  const run = async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    await runCli(["terminal", "status", "--json"], {
      cwd: root,
      stdout: (message) => stdout.push(message),
      stderr: (message) => stderr.push(message),
    });
    return { issues: JSON.parse(stdout.join("")).issues, stderr: stderr.join("") };
  };
  const stored = await run();
  expect(stored.stderr).toBe("");

  await rm(resolve(root, lifecycle), { force: true });
  await rm(resolve(root, preparation), { recursive: true, force: true });
  await mkdir(dirname(resolve(root, preparation)), { recursive: true });
  await writeFile(resolve(root, preparation), "not a directory\n");
  const unstored = await run();
  expect(unstored.issues).toEqual(stored.issues);
  for (const cache of keptCaches)
    expect(unstored.stderr.split(`the ${cache} preparation cache`).length - 1).toBe(1);
  expect(unstored.stderr).toContain("The next status prepares it again.");
}, 60_000);
