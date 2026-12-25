import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { defaultRepositoryKnowledgePolicy, scanRepositoryKnowledge } from "../src/index.js";
import { RepositoryScanObservations } from "../src/scan-observations.js";
import { walkRepositoryScanTree, type ScanWalkStep } from "../src/scan-walk.js";

/**
 * The scan walk lists, probes, and stats concurrently, so calls finish out of order. These tests
 * slow the calls for names that sort first, and check that the steps, and the failure a scan
 * reports, still follow a sequential depth-first walk in sorted name order.
 */
const slowed = vi.hoisted(() => ({
  /** Absolute path suffixes whose listing or stat waits before it starts. */
  delayed: new Map<string, number>(),
  /** Absolute path suffixes whose listing or stat fails with this code. */
  failing: new Map<string, string>(),
  finished: [] as string[],
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const around =
    <A extends unknown[], R>(call: (path: string, ...rest: A) => Promise<R>) =>
    async (path: string, ...rest: A): Promise<R> => {
      const name = String(path);
      const match = (table: Map<string, unknown>) =>
        [...table.keys()].find((suffix) => name.endsWith(suffix));
      const delay = match(slowed.delayed);
      if (delay !== undefined)
        await new Promise((proceed) => setTimeout(proceed, slowed.delayed.get(delay)));
      const failure = match(slowed.failing);
      if (failure !== undefined) {
        const error = new Error(`${name}: ${slowed.failing.get(failure)}`) as NodeJS.ErrnoException;
        error.code = slowed.failing.get(failure);
        throw error;
      }
      const result = await call(name, ...rest);
      slowed.finished.push(name);
      return result;
    };
  return {
    ...actual,
    readdir: around(actual.readdir as never) as typeof actual.readdir,
    lstat: around(actual.lstat as never) as typeof actual.lstat,
  };
});

const roots: string[] = [];

beforeEach(() => {
  slowed.delayed.clear();
  slowed.failing.clear();
  slowed.finished.length = 0;
});
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function tree(files: Record<string, string>, links: Record<string, string> = {}) {
  const root = await fs.realpath(await fs.mkdtemp(resolve(tmpdir(), "lervo-scan-walk-")));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    await fs.mkdir(resolve(root, path, ".."), { recursive: true });
    await fs.writeFile(resolve(root, path), content);
  }
  for (const [path, target] of Object.entries(links)) await fs.symlink(target, resolve(root, path));
  return root;
}

/** Each step as one comparable line; a listing shows its repository path. */
function lines(root: string, steps: readonly ScanWalkStep[]): string[] {
  const relative = (absolute: string) =>
    absolute === root
      ? "."
      : absolute
          .slice(root.length + 1)
          .split(sep)
          .join("/");
  return steps.map((step) => {
    if (step.kind === "listing") return `listing ${relative(step.directory)}`;
    if (step.kind === "nested_working_tree") return `nested ${relative(step.absolute)}`;
    if (step.kind === "file") return `file ${step.path} ${step.stat.kind}`;
    if (step.kind === "failure") return `failure ${(step.error as NodeJS.ErrnoException).code}`;
    return `${step.kind} ${step.path}`;
  });
}

it("records steps in sorted depth-first order while the first names finish last", async () => {
  const root = await tree(
    {
      "Z.md": "z",
      "b.md": "b",
      "a.md": "a",
      ".DS_Store": "",
      "docs/two.md": "2",
      "docs/one.md": "1",
      "docs/deep/three.md": "3",
      "ignored/kept-out.md": "i",
      "private.md": "p",
      "vendor/.git": "gitdir: elsewhere",
      "vendor/inside.md": "v",
    },
    { "link.md": "a.md" },
  );
  slowed.delayed.set(`${sep}a.md`, 40);
  slowed.delayed.set(`${sep}docs`, 30);
  slowed.delayed.set(`${sep}docs${sep}deep`, 20);

  const walked = await walkRepositoryScanTree({
    root,
    observations: new RepositoryScanObservations(Date.now),
    excluded: (path) => path === "private.md",
    ignored: (path) => path === "ignored",
    maxFiles: 100,
  });

  expect(walked.passedFileLimit).toBe(false);
  expect(lines(root, walked.steps)).toEqual([
    "listing .",
    "file a.md observed",
    "file b.md observed",
    "listing docs",
    "listing docs/deep",
    "file docs/deep/three.md observed",
    "file docs/one.md observed",
    "file docs/two.md observed",
    "symbolic_link link.md",
    "excluded private.md",
    "nested vendor",
    "file Z.md observed",
  ]);
  // The calls did run concurrently: a later name finished before the slowed first one.
  const finished = slowed.finished.map((path) => path.slice(root.length + 1));
  expect(finished.indexOf("Z.md")).toBeLessThan(finished.indexOf("a.md"));
});

it("stops where a sequential walk stops once the walk passed the file limit", async () => {
  const root = await tree({ "a.md": "a", "b.md": "b", "c.md": "c", "d.md": "d" });

  const walked = await walkRepositoryScanTree({
    root,
    observations: new RepositoryScanObservations(Date.now),
    excluded: () => false,
    ignored: () => false,
    maxFiles: 2,
  });

  expect(walked.passedFileLimit).toBe(true);
  expect(lines(root, walked.steps)).toEqual([
    "listing .",
    "file a.md observed",
    "file b.md observed",
    "file c.md skipped",
  ]);
  expect(slowed.finished.filter((path) => /[cd]\.md$/u.test(path))).toEqual([]);
});

async function repository(files: Record<string, string>) {
  const root = await tree(files);
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: "ignore" });
  return root;
}

const scan = (root: string, maxFiles = defaultRepositoryKnowledgePolicy.limits.maxFiles) =>
  scanRepositoryKnowledge({
    repositoryRoot: root,
    projectId: "prj_scanwalkfixture",
    policy: {
      ...defaultRepositoryKnowledgePolicy,
      limits: { ...defaultRepositoryKnowledgePolicy.limits, maxFiles },
    },
  });

it("reports the failure a sequential walk meets first, not the one that finished first", async () => {
  const root = await repository({ "a.md": "a", "docs/one.md": "1" });
  // The vanished file sorts first but fails last; the unreadable directory fails at once.
  slowed.delayed.set(`${sep}a.md`, 40);
  slowed.failing.set(`${sep}a.md`, "ENOENT");
  slowed.failing.set(`${sep}docs`, "EACCES");

  await expect(scan(root)).rejects.toMatchObject({
    code: "source_bytes_changed",
    message: "a.md changed during the scan.",
  });
});

it("fails a scan past the file limit before a later failure the walk did not reach", async () => {
  const root = await repository({ "a.md": "a", "b.md": "b", "docs/one.md": "1" });
  slowed.failing.set(`${sep}docs${sep}one.md`, "ENOENT");

  await expect(scan(root, 2)).rejects.toMatchObject({ code: "knowledge_source_limit_exceeded" });
});

it("reports a failure earlier in order when later files passed the limit first", async () => {
  const files: Record<string, string> = { "a/b/c/d/e/locked/inside.md": "l" };
  for (let index = 0; index < 20; index += 1)
    files[`z/f${String(index).padStart(2, "0")}.md`] = "z";
  const root = await repository(files);
  // The deep unreadable directory sorts first, but the shallow files finish and pass the limit
  // before its listing fails.
  slowed.delayed.set(`${sep}a`, 40);
  slowed.failing.set(`${sep}locked`, "EACCES");

  await expect(scan(root, 10)).rejects.toMatchObject({ code: "EACCES" });
});

it("observes the files before the limit in order when later files passed it first", async () => {
  const root = await repository({
    "a/one.md": "1",
    "a/two.md": "2",
    "z1.md": "z",
    "z2.md": "z",
    "z3.md": "z",
  });
  // The root's files are counted before the slowed directory lists, so in completion order the
  // files under it come past the limit; in sorted order they come first and one vanished.
  slowed.delayed.set(`${sep}a`, 40);
  slowed.failing.set(`${sep}two.md`, "ENOENT");

  await expect(scan(root, 3)).rejects.toMatchObject({
    code: "source_bytes_changed",
    message: "a/two.md changed during the scan.",
  });
});
