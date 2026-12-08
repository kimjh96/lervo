import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it, vi } from "vitest";

// Each step of a web refresh is recorded as it starts; the clock passes the bound once the step
// named `passAfter` finishes, so no later step may start and the stored web stays as it was.
const steps = vi.hoisted(() => ({
  on: false,
  started: [] as string[],
  passAfter: null as string | null,
  passed: false,
}));

vi.mock("../src/source-lineage.js", async (original) => {
  const real = await original<typeof import("../src/source-lineage.js")>();
  return { ...real, loadDocumentMoveLineages: step("lineage", real.loadDocumentMoveLineages) };
});
vi.mock("../src/relation-web-store.js", async (original) => {
  const real = await original<typeof import("../src/relation-web-store.js")>();
  return {
    ...real,
    readRelationWebStore: step("previous", real.readRelationWebStore),
    writeRelationWebStore: step("write", real.writeRelationWebStore),
  };
});
vi.mock("../src/relation-web.js", async (original) => {
  const real = await original<typeof import("../src/relation-web.js")>();
  return { ...real, buildRelationWeb: step("build", real.buildRelationWeb) };
});

function step<Arguments extends unknown[], Result>(
  name: string,
  run: (...args: Arguments) => Result,
): (...args: Arguments) => Result {
  const finish = () => {
    if (steps.on && steps.passAfter === name) steps.passed = true;
  };
  return (...args) => {
    if (steps.on) steps.started.push(name);
    const result = run(...args);
    if (result instanceof Promise) return result.finally(finish) as Result;
    finish();
    return result;
  };
}

const { refreshRelationWeb } = await import("../src/relation-web-refresh.js");
const { readRelationWebStore, RELATION_WEB_STATE_PATH } =
  await import("../src/relation-web-store.js");
const { WorkDeadlineExceededError } = await import("../src/work-deadline.js");

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  steps.on = false;
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const ORDER = ["lineage", "previous", "build"] as const;

it("starts no later step and writes no web once the bound passes after any refresh step", async () => {
  const root = await mkdtemp(join(tmpdir(), "lervo-web-refresh-deadline-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_webrefreshdeadline" }));
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  await write("src/runtime.ts", "export const alive = true;\n");
  await write("docs/specs/runtime.md", "# Runtime\n\nSee `src/runtime.ts`.\n");
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  const base = git("rev-parse", "HEAD");
  const now = new Date();
  await refreshRelationWeb(root, { commands: [], now });
  await write("docs/specs/runtime.md", "# Runtime\n\nSee `src/runtime.ts` again.\n");
  git("add", "-A");
  git("commit", "-q", "-m", "change the document");
  const head = git("rev-parse", "HEAD");
  const observed = () => readRelationWebStore(resolve(root, RELATION_WEB_STATE_PATH));

  const frozen = performance.now();
  vi.spyOn(performance, "now").mockImplementation(() => (steps.passed ? frozen + 2_000 : frozen));
  const refresh = () => refreshRelationWeb(root, { commands: [], now, deadlineAt: frozen + 1_000 });

  for (const passAfter of ORDER) {
    steps.started = [];
    steps.passAfter = passAfter;
    steps.passed = false;
    steps.on = true;
    const step = `past the bound after ${passAfter}`;
    await expect(refresh(), step).rejects.toBeInstanceOf(WorkDeadlineExceededError);
    steps.on = false;
    // The checkout reads end at one check, so no step after them starts; the stored web's read and
    // the build are local and synchronous, so the check before the write is the next one.
    expect(steps.started, step).toEqual(passAfter === "lineage" ? ["lineage"] : [...ORDER]);
    expect(observed()?.observedRevision, step).toBe(base);
  }

  // Within the bound, every step runs in this order and the refresh writes the web at HEAD.
  steps.started = [];
  steps.passAfter = null;
  steps.passed = false;
  steps.on = true;
  expect(await refresh()).toMatchObject({ status: "current" });
  steps.on = false;
  expect(steps.started).toEqual([...ORDER, "write"]);
  expect(observed()?.observedRevision).toBe(head);
});
