import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  measureProcessCost,
  observeDocumentFreshnessFindings,
  readStoppedPreparationRecords,
  withRepositoryScansAbandonedBy,
} from "../src/index.js";
import { preparationCachePath } from "../src/preparation-cache-file.js";
import * as fileSource from "../src/scanner-file-source.js";

// ADR-1173: a document check that its turn cuts leaves what it read to the next one.

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const CODE = Array.from({ length: 10 }, (_, index) => `src/file-${index}.ts`);

/** A committed repository with ten code files, seen past the files' racy window. */
async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-kept-check-"));
  roots.push(root);
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_keptcheck" }));
  await mkdir(resolve(root, "src"));
  await mkdir(resolve(root, "docs"));
  await writeFile(resolve(root, "docs/guide.md"), "# Guide\n\nSee [the gone](gone.md).\n");
  for (const path of CODE) await writeFile(resolve(root, path), "export const kept = 1;\n");
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
  return root;
}

const observe = (root: string) =>
  observeDocumentFreshnessFindings({ repositoryRoot: root, now: new Date() });

const isCode = (path: string) => CODE.includes(path);

/** Hears each code file whose bytes are read, by a scan that keeps readings and by one that does not. */
function hearReads(heard: (path: string) => void) {
  const spies = (["readRepositoryFile", "readRepositoryFileSource"] as const).map((name) => {
    const read = fileSource[name] as (...args: unknown[]) => Promise<unknown>;
    return vi.spyOn(fileSource, name).mockImplementation((async (...args: unknown[]) => {
      const reading = await read(...args);
      const { path } = args[1] as { path: string };
      if (isCode(path)) heard(path);
      return reading;
    }) as never);
  });
  return () => spies.forEach((spy) => spy.mockRestore());
}

/** What a check found, and which code files it read. */
async function check(root: string) {
  const read: string[] = [];
  const stop = hearReads((path) => read.push(path));
  const observation = await observe(root);
  stop();
  return { observation, read: read.sort() };
}

/** Cuts a check as the bound of its turn does, once it has read `files` code files. */
async function cutAfterReading(root: string, files: number) {
  const bound = new AbortController();
  const read: string[] = [];
  const stop = hearReads((path) => {
    if (read.push(path) === files) bound.abort();
  });
  const { cost } = await measureProcessCost(async () => {
    await expect(
      withRepositoryScansAbandonedBy(bound.signal, () => observe(root)),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
  stop();
  return { read, cost };
}

describe("the readings of a document check (ADR-1173)", () => {
  it("reads after a cut only what the cut check had not read", async () => {
    const root = await repository();
    const cut = await cutAfterReading(root, 4);
    const next = await check(root);
    expect(next.observation).toMatchObject({ status: "observed" });
    expect(next.read).toEqual(CODE.filter((path) => !cut.read.includes(path)));
    expect(next.read.length).toBeLessThan(CODE.length);
  });

  it("reads only an edited file after a whole check, and finds the same", async () => {
    const root = await repository();
    const first = await check(root);
    expect(first.read).toEqual(CODE);
    const findings = first.observation.findings.map(({ documentPath }) => documentPath);
    expect(findings).toEqual(["docs/guide.md"]);

    expect(await check(root)).toMatchObject({ read: [] });

    await appendFile(resolve(root, CODE[3]!), "export const edited = 2;\n");
    vi.setSystemTime(Date.now() + 60_000);
    const edited = await check(root);
    expect(edited).toMatchObject({ read: [CODE[3]] });
    expect(edited.observation.findings.map(({ documentPath }) => documentPath)).toEqual(findings);
  });

  it("records a cache that a cut check could not store", async () => {
    const root = await repository();
    await mkdir(resolve(root, preparationCachePath("file-reads"), "entry"), { recursive: true });
    await cutAfterReading(root, 4);
    const { records } = await readStoppedPreparationRecords(root);
    expect(records.map(({ unstored }) => unstored.cache)).toContain("file-reads");
  });
});

describe("the time of a document check (ADR-1173)", () => {
  it("names each step of a whole check", async () => {
    const root = await repository();
    const { cost } = await measureProcessCost(() => observe(root));
    expect(Object.keys(cost.scopes)).toEqual(
      expect.arrayContaining([
        "lint",
        "lint/scan",
        "lint/normalization",
        "lint/references",
        "lint/connections",
        "lint/staleness",
        "lint/stored_knowledge",
        "lifecycle",
        "suspicions",
        "code_names",
        "supersession",
        "path_history",
        "questions",
      ]),
    );
  });

  it("names the steps of a cut check up to where it was cut", async () => {
    const root = await repository();
    const { cost } = await cutAfterReading(root, 4);
    expect(cost.scopes).toMatchObject({ lint: { calls: 1 }, "lint/scan": { calls: 1 } });
    expect(cost.scopes).not.toHaveProperty("questions");
  });
});
