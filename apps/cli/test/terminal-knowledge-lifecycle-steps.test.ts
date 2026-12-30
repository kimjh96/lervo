import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import {
  createKnowledgeInstructionBootstrapPlan,
  createKnowledgeInstructionBridgePlan,
  createKnowledgeMigrationPlan,
  createRepositoryLayoutMigrationPlan,
  lintRepositoryKnowledge,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import {
  inspectStructuralLifecycle,
  inspectValidationLifecycle,
} from "../src/terminal-knowledge-lifecycle-steps.js";

// The real plan and lint run unless a test says what one of them answers.
vi.mock("@lervo/repository-knowledge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lervo/repository-knowledge")>();
  return {
    ...actual,
    createKnowledgeInstructionBootstrapPlan: vi.fn(actual.createKnowledgeInstructionBootstrapPlan),
    createKnowledgeInstructionBridgePlan: vi.fn(actual.createKnowledgeInstructionBridgePlan),
    createKnowledgeMigrationPlan: vi.fn(actual.createKnowledgeMigrationPlan),
    createRepositoryLayoutMigrationPlan: vi.fn(actual.createRepositoryLayoutMigrationPlan),
    lintRepositoryKnowledge: vi.fn(actual.lintRepositoryKnowledge),
  };
});

const bootstrapPlan = vi.mocked(createKnowledgeInstructionBootstrapPlan);
const lint = vi.mocked(lintRepositoryKnowledge);

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lifecycle-steps-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_lifecycle_steps" }));
  return root;
}

async function structuralCodes(root: string): Promise<string[]> {
  const { issues } = await inspectStructuralLifecycle({
    root,
    supplementalSources: [],
    preparedScan: undefined,
    documentFacts: undefined,
  });
  return issues.map(({ code }) => code).filter((code) => code.startsWith("instruction_"));
}

async function validationCodes(root: string): Promise<string[]> {
  const { issues } = await inspectValidationLifecycle({
    root,
    supplementalSources: [],
    preparedScan: undefined,
    stalenessGit: undefined,
    documentFacts: undefined,
    keepReadings: undefined,
  });
  return issues.map(({ code }) => code);
}

it("names an instruction bootstrap only when its plan has something to do", async () => {
  const root = await repository();
  expect(await structuralCodes(root)).toEqual([]);

  const plan = await createKnowledgeInstructionBootstrapPlan({ repositoryRoot: root });
  expect(plan.status).toBe("not_applicable");
  for (const status of ["review_required", "blocked"] as const) {
    bootstrapPlan.mockResolvedValueOnce({ ...plan, status });
    expect(await structuralCodes(root)).toEqual([`instruction_canonical_bootstrap_${status}`]);
  }
});

it("names a failed bootstrap plan once, by its failure and by no status", async () => {
  const root = await repository();
  bootstrapPlan.mockRejectedValueOnce(new Error("the plan failed"));
  expect(await structuralCodes(root)).toEqual(["instruction_canonical_bootstrap_failed"]);
});

it("gives the facts and one set of derivations to each plan that reads documents", async () => {
  const root = await repository();
  const layout = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
  const structural = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" });
  const plans = [
    vi.mocked(createRepositoryLayoutMigrationPlan),
    vi.mocked(createKnowledgeMigrationPlan),
    vi.mocked(createKnowledgeInstructionBridgePlan),
  ];
  for (const plan of plans) plan.mockClear();
  // Each plan runs only once the one before it has nothing to do.
  vi.mocked(createRepositoryLayoutMigrationPlan).mockResolvedValueOnce({
    ...layout,
    status: "current",
  });
  vi.mocked(createKnowledgeMigrationPlan).mockResolvedValueOnce({ ...structural, operations: [] });
  const documentFacts = () => null;
  await inspectStructuralLifecycle({
    root,
    supplementalSources: [],
    preparedScan: undefined,
    documentFacts,
  });
  const given = plans.map(({ mock }) => mock.calls.map(([input]) => input));
  expect(given.map((calls) => calls.length)).toEqual([1, 1, 1]);
  expect(given.flat().map((input) => input.documentFacts)).toEqual([
    documentFacts,
    documentFacts,
    documentFacts,
  ]);
  const [derivations] = given.flat().map((input) => input.derivations);
  expect(derivations).toBeDefined();
  for (const input of given.flat()) expect(input.derivations).toBe(derivations);
});

it("fails the lint of a repository that is partly read, or read whole and not valid", async () => {
  const root = await repository();
  const passing = await lintRepositoryKnowledge(root);
  expect(passing).toMatchObject({ coverage: "complete", valid: true });
  expect(await validationCodes(root)).toEqual([]);
  for (const problem of [{ coverage: "partial" as const }, { valid: false }]) {
    lint.mockResolvedValueOnce({ ...passing, ...problem });
    expect(await validationCodes(root)).toEqual(["repository_knowledge_lint_failed"]);
  }
});
