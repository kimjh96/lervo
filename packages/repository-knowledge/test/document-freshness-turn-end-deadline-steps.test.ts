import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it, vi } from "vitest";

// Each step of the recording turn end is recorded as it starts; the clock passes the bound once
// the step named `passAfter` finishes, so no later step may start.
const steps = vi.hoisted(() => ({
  started: [] as string[],
  passAfter: null as string | null,
  passed: false,
  /** The step that fails for a reason other than the bound. */
  failAt: null as string | null,
  /** A confirmation the stored sets return, so the turn end hashes a document after reading them. */
  confirmedAt: "",
}));

vi.mock("../src/relation-web-change-refresh.js", async (original) => {
  const real = await original<typeof import("../src/relation-web-change-refresh.js")>();
  return { ...real, refreshRelationWebOfChange: step("web", real.refreshRelationWebOfChange) };
});
vi.mock("../src/policy.js", async (original) => {
  const real = await original<typeof import("../src/policy.js")>();
  return {
    ...real,
    loadRepositoryKnowledgePolicy: step("policy", real.loadRepositoryKnowledgePolicy),
  };
});
vi.mock("../src/document-freshness-previous-headers.js", async (original) => {
  const real = await original<typeof import("../src/document-freshness-previous-headers.js")>();
  return { ...real, previousHeaderExtractions: step("headers", real.previousHeaderExtractions) };
});
vi.mock("../src/document-freshness-suspicion-store.js", async (original) => {
  const real = await original<typeof import("../src/document-freshness-suspicion-store.js")>();
  return {
    ...real,
    readDocumentFreshnessSuspicionSets: step("sets", async () => [
      {
        documents: [
          {
            documentPath: "docs/guide.md",
            reasons: [
              { reason: "path_changed", target: "path:src/runtime.ts", line: 3, via: null },
            ],
            settlement: {
              settlement: "confirmed",
              occurredAt: steps.confirmedAt,
              documentHash: "sha256:elsewhere",
            },
          },
        ],
      },
    ]),
    updateDocumentFreshnessSuspicionSets: step("record", real.updateDocumentFreshnessSuspicionSets),
  };
});
vi.mock("../src/document-freshness-unresolved.js", async (original) => {
  const real = await original<typeof import("../src/document-freshness-unresolved.js")>();
  return { ...real, documentFreshnessCurrentHash: step("hash", real.documentFreshnessCurrentHash) };
});

function step<Arguments extends unknown[], Result>(
  name: string,
  run: (...args: Arguments) => Result,
): (...args: Arguments) => Result {
  const finish = () => {
    if (steps.passAfter === name) steps.passed = true;
  };
  return (...args) => {
    steps.started.push(name);
    if (steps.failAt === name) throw new Error(`${name} failed`);
    const result = run(...args);
    if (result instanceof Promise) return result.finally(finish) as Result;
    finish();
    return result;
  };
}

const { refreshRelationWeb } = await import("../src/relation-web-refresh.js");
const { readRelationWebStore, RELATION_WEB_STATE_PATH } =
  await import("../src/relation-web-store.js");
const { readDocumentFreshnessUncheckedChanges } =
  await import("../src/document-freshness-unchecked-store.js");
const { checkDocumentFreshnessAtTurnEnd } = await import("../src/document-freshness-turn-end.js");

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const ORDER = ["web", "policy", "headers", "sets", "hash"] as const;
/** The step the unchecked record names when the bound passes after each mocked step. */
const FAILED_STEP = {
  web: "relation_web",
  policy: "policy",
  headers: "headers",
  sets: "suspicion_sets",
  hash: "judgment",
} as const;

/** A turn that changed `src/runtime.ts`, which two documents name, and its recording turn end. */
async function changedTurn() {
  const root = await mkdtemp(join(tmpdir(), "lervo-turn-end-steps-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_turnendsteps" }));
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  await write("src/runtime.ts", "export const alive = true;\n");
  await write("docs/specs/runtime.md", "# Runtime\n\nSee `src/runtime.ts`.\n");
  await write("docs/guide.md", "# Guide\n\nSee `src/runtime.ts`.\n");
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  const base = git("rev-parse", "HEAD");
  const now = new Date();
  await refreshRelationWeb(root, { commands: [], now });
  await write("src/runtime.ts", "export const alive = false;\n");
  git("add", "-A");
  git("commit", "-q", "-m", "change the runtime");
  const head = git("rev-parse", "HEAD");
  const turnStartedAt = new Date(now.getTime() - 60_000);
  steps.confirmedAt = now.toISOString();

  const frozen = performance.now();
  vi.spyOn(performance, "now").mockImplementation(() => (steps.passed ? frozen + 2_000 : frozen));
  const turnEnd = () =>
    checkDocumentFreshnessAtTurnEnd({
      root,
      change: {
        baseRevision: base,
        headRevision: head,
        authoredPaths: ["src/runtime.ts"],
        createdCommits: [head],
        commitStarts: [],
      },
      turnStartedAt,
      sessionDigest: "sha256:session",
      checkoutDigest: "sha256:checkout",
      workId: null,
      now,
      record: true,
      deadlineAt: frozen + 1_000,
    });
  const uncheckedPath = resolve(root, ".lervo/state/knowledge/freshness-suspicions/unchecked.json");
  return { root, base, head, turnEnd, uncheckedPath };
}

it("starts no later step and records no set once the bound passes after any step (pli_0112a7d7)", async () => {
  const { root, base, head, turnEnd, uncheckedPath } = await changedTurn();
  for (const passAfter of [null, ...ORDER]) {
    await rm(uncheckedPath, { force: true });
    steps.started = [];
    steps.passAfter = passAfter;
    steps.passed = passAfter === null;
    const result = await turnEnd();
    const step = `past the bound ${passAfter === null ? "from the start" : `after ${passAfter}`}`;
    expect(steps.started, step).toEqual(
      passAfter === null ? [] : ORDER.slice(0, ORDER.indexOf(passAfter) + 1),
    );
    expect(result, step).toMatchObject({ status: "unchecked", reasonCode: "deadline_exceeded" });
    // A web refresh that finished within the bound wrote the web; one past it wrote nothing.
    expect(
      readRelationWebStore(resolve(root, RELATION_WEB_STATE_PATH))?.observedRevision,
      step,
    ).toBe(passAfter === null ? base : head);
    expect(
      (await readDocumentFreshnessUncheckedChanges(root)).map((change) => [
        change.reasonCode,
        change.failedStep,
      ]),
      step,
    ).toEqual([
      ["deadline_exceeded", passAfter === null ? "before_check" : FAILED_STEP[passAfter]],
    ]);
  }

  // Within the bound, every step runs in this order and the turn end records its set.
  steps.started = [];
  steps.passAfter = null;
  steps.passed = false;
  expect(await turnEnd()).toMatchObject({ status: "checked" });
  expect(steps.started.slice(0, ORDER.length)).toEqual([...ORDER]);
  expect(steps.started).toContain("record");
  expect(readRelationWebStore(resolve(root, RELATION_WEB_STATE_PATH))?.observedRevision).toBe(head);
});

it("comes back unchecked, with the step and checkout, when a step fails (pli_c414a75e)", async () => {
  const { root, turnEnd, uncheckedPath } = await changedTurn();
  steps.passAfter = null;
  steps.passed = false;
  for (const failAt of ["web", "sets", "hash"] as const) {
    await rm(uncheckedPath, { force: true });
    steps.failAt = failAt;
    expect(await turnEnd(), failAt).toMatchObject({
      status: "unchecked",
      reasonCode: "check_failed",
    });
    steps.failAt = null;
    expect(await readDocumentFreshnessUncheckedChanges(root), failAt).toMatchObject([
      {
        reasonCode: "check_failed",
        failedStep: FAILED_STEP[failAt],
        checkoutDigest: "sha256:checkout",
      },
    ]);
  }
});
