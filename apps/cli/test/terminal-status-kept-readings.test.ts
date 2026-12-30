import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import type { UnstoredPreparationCache } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { runCli } from "../src/main.js";
import {
  inspectTerminalRepositoryKnowledge,
  recordRepositoryKnowledgeLifecycle,
} from "../src/terminal-knowledge-lifecycle-inspection.js";
import { captureTerminalRepositorySnapshot } from "../src/terminal-repository-snapshot.js";

const preparation = ".lervo/state/knowledge/indexes/query-preparation";
const lifecycle = ".lervo/state/terminal-integration/knowledge-lifecycle-cache.json";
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
    const { revision } = await captureTerminalRepositorySnapshot(root);
    return inspectTerminalRepositoryKnowledge({
      root,
      repositoryRevision: revision,
      supplementalSources: [],
      keepReadings,
    });
  };
  const whole = await inspect();
  await expect(access(resolve(root, preparation))).rejects.toThrow();

  const unstored: UnstoredPreparationCache[] = [];
  const keep = (caches: readonly UnstoredPreparationCache[]) => unstored.push(...caches);
  expect(await inspect(keep)).toEqual(whole);
  for (const cache of ["file-reads", "source-units", "author-histories", "document-revisions"])
    await access(resolve(root, preparation, `${cache}.cache`));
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
    const { revision } = await captureTerminalRepositorySnapshot(root);
    await inspectTerminalRepositoryKnowledge({
      root,
      repositoryRevision: revision,
      supplementalSources: [],
      keepReadings: () => undefined,
    });
    return (await readFile(calls, "utf8")).split("\n").filter((call) => /\blog\b/u.test(call));
  };
  expect((await histories("export const first = 1;\n")).length).toBeGreaterThan(0);
  expect(await histories("export const second = 2;\n")).toEqual([]);
}, 60_000);

it("keeps no readings for the recording that runs in the background", async () => {
  const root = await repository();
  const { revision } = await captureTerminalRepositorySnapshot(root);
  expect(await recordRepositoryKnowledgeLifecycle(root, revision)).toBe("recorded");
  await expect(access(resolve(root, preparation))).rejects.toThrow();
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
  for (const cache of ["file-reads", "source-units", "author-histories", "document-revisions"])
    expect(unstored.stderr.split(`the ${cache} preparation cache`).length - 1).toBe(1);
  expect(unstored.stderr).toContain("The next status prepares it again.");
}, 60_000);
