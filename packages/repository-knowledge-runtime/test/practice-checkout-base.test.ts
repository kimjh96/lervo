import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settlePracticeAssessment } from "../src/practice-assessment.js";
import { practiceResumeAt } from "../src/practice-deferral.js";
import { draftOrReviewPractice } from "../src/practice-draft.js";
import { materializePractice } from "../src/practice-materialization.js";
import { retirePracticeSkill } from "../src/practice-retirement.js";
import { readPracticeState } from "../src/practice-store.js";
import { assessPracticeUsage } from "../src/practice-usage.js";
import { now, practice, practiceContext, work } from "./practice-fixture.js";

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  review: vi.fn(),
  delegation: vi.fn(),
  usage: {
    usageState: "unused_with_coverage" as const,
    coverage: "complete" as const,
    observedTurns: 20,
    nativeInvocations: 0,
    managedInvocations: 0,
    lastObservedAt: null,
    reevaluate: true,
    healthItem: false,
  },
  route: null as null | "store" | "held" | "view",
}));
vi.mock("../src/practice-provider.js", () => ({ callPracticeProvider: mocks.call }));
vi.mock("../src/practice-usage-review.js", () => ({ reviewPracticeUsage: mocks.review }));
vi.mock("../src/practice-usage-projection.js", () => ({
  projectPracticeVersionUsage: () => mocks.usage,
}));
vi.mock("../src/practice-catalog.js", async (load) => ({
  ...(await load<typeof import("../src/practice-catalog.js")>()),
  loadPracticeCatalog: async () => ({
    complete: true,
    digest: "catalog",
    readRoots: ["*"],
    readablePaths: [],
    skills: [],
    rules: [],
  }),
}));
vi.mock("../src/delegation.js", () => ({
  loadConvergenceDelegation: async () => ({
    contentHash: "delegation",
    delegation: {
      normalizationRoots: [".agents/skills"],
      integrationTarget: { ref: "integration" },
    },
  }),
  assertConvergenceDelegation: mocks.delegation,
}));
vi.mock("../src/integration-target-sync.js", () => ({
  resolveIntegrationTarget: async () => null,
}));
vi.mock("../src/practice-assignment.js", () => ({
  withPracticeAssignment: async (input: {
    role: string;
    run(authority: unknown): Promise<unknown>;
  }) =>
    input.run({
      agent: { agentId: input.role },
      assignment: { lease: { sessionId: `session-${input.role}` } },
    }),
}));
vi.mock("../src/convergence-owner-fence.js", () => ({
  knowledgeOutputCommitGrant: async () => ({ allowed: true, hostHash: null }),
}));
vi.mock("../src/knowledge-write-route.js", async (load) => {
  const actual = await load<typeof import("../src/knowledge-write-route.js")>();
  return {
    ...actual,
    readKnowledgeOwnerWriteRoute: async (root: string) =>
      mocks.route === null
        ? actual.readKnowledgeOwnerWriteRoute(root)
        : ({ route: mocks.route } as Awaited<
            ReturnType<typeof actual.readKnowledgeOwnerWriteRoute>
          >),
  };
});

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  vi.clearAllMocks();
  mocks.route = null;
  mocks.review.mockResolvedValue("keep");
  mocks.delegation.mockResolvedValue({
    normalizationRoots: [".agents/skills"],
    canonicalRoots: [],
  });
  const state = await mkdtemp(resolve(tmpdir(), "lervo-practice-base-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const git = (root: string, ...args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });

/** A pushed repository that holds its knowledge as files. */
async function checkout(): Promise<string> {
  const base = await mkdtemp(resolve(tmpdir(), "lervo-practice-base-"));
  roots.push(base);
  const root = resolve(base, "checkout");
  git(base, "init", "--quiet", "--bare", "--initial-branch=main", resolve(base, "remote.git"));
  git(base, "init", "--quiet", "--initial-branch=main", root);
  git(root, "config", "user.name", "Owner");
  git(root, "config", "user.email", "owner@example.invalid");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_practice_fixture" }));
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "chore: seed");
  git(root, "remote", "add", "origin", resolve(base, "remote.git"));
  git(root, "push", "--quiet", "origin", "main");
  git(root, "remote", "set-head", "origin", "main");
  return root;
}

const waits = [
  ["repository_not_on_base", (root: string) => git(root, "checkout", "--quiet", "-b", "feature")],
  [
    "repository_base_has_other_commits",
    (root: string) => {
      writeFileSync(resolve(root, "owner.md"), "The owner's own words.\n");
      git(root, "add", "owner.md");
      git(root, "commit", "--quiet", "-m", "docs: the owner's own");
    },
  ],
] as const;

async function withCandidate(root: string) {
  const context = practiceContext(root);
  const state = await readPracticeState(root);
  await settlePracticeAssessment({ context, state, work, value: practice, readRoots: ["*"] });
  return { context, state, candidate: state.candidates[0]! };
}

/** A published skill whose use is due for review. */
async function withSkill(root: string) {
  const prepared = await withCandidate(root);
  const skill = {
    name: practice.name,
    path: `.agents/skills/${practice.name}/SKILL.md`,
    versionHash: sha256("generated version"),
    candidateId: prepared.candidate.candidateId,
    commit: "commit",
    exposedAt: null,
    reevaluatedAt: null,
    resumeAt: null as string | null,
  };
  prepared.state.generated.push(skill);
  return { ...prepared, skill };
}

describe("practice in a checkout that takes no Lervo commit (ADR-0610, ADR-0704)", () => {
  it.each(waits)("holds an accepted draft with %s and writes nothing", async (reason, leave) => {
    const root = await checkout();
    const { context, state, candidate } = await withCandidate(root);
    mocks.call.mockImplementation(async (input: { kind: string }) =>
      input.kind === "draft"
        ? { overlap: "new", target: null, targetPath: null, practice }
        : { decision: "accept", reasonCode: "accepted" },
    );
    await draftOrReviewPractice(context, state, candidate);
    await draftOrReviewPractice(context, state, candidate);
    expect(candidate.state).toBe("reviewed_accepted");
    leave(root);
    const before = [git(root, "rev-parse", "HEAD"), git(root, "status", "--porcelain")];
    await expect(materializePractice(context, state, candidate)).rejects.toThrow(reason);
    expect([git(root, "rev-parse", "HEAD"), git(root, "status", "--porcelain")]).toEqual(before);
    await expect(access(resolve(root, ".agents/skills", practice.name))).rejects.toThrow();
    expect(candidate.state).toBe("reviewed_accepted");
  });

  it.each(waits)(
    "holds a retirement with %s before it asks for authority",
    async (reason, leave) => {
      const root = await checkout();
      const { context, state, skill } = await withSkill(root);
      leave(root);
      await expect(retirePracticeSkill(context, state, skill, mocks.usage)).rejects.toThrow(reason);
      expect(mocks.delegation).not.toHaveBeenCalled();
    },
  );

  it.each(waits)("asks for no usage review with %s, and looks again later", async (_r, leave) => {
    const root = await checkout();
    const { context, state, skill } = await withSkill(root);
    leave(root);
    await assessPracticeUsage(context, state, "write");
    expect(mocks.review).not.toHaveBeenCalled();
    expect(skill.reevaluatedAt).toBeNull();
    expect(skill.resumeAt).toBe(new Date(now.getTime() + 30 * 60_000).toISOString());
  });

  it("reviews usage on a clean base branch", async () => {
    const { context, state } = await withSkill(await checkout());
    await assessPracticeUsage(context, state, "write");
    expect(mocks.review).toHaveBeenCalledOnce();
  });

  it.each(waits)("never waits with %s once the store holds the skill", async (_r, leave) => {
    const root = await checkout();
    const { context, state } = await withSkill(root);
    leave(root);
    mocks.route = "store";
    await assessPracticeUsage(context, state, "write");
    expect(mocks.review).toHaveBeenCalledOnce();
  });

  it("wakes the cycle for a base wait only every thirty minutes", () => {
    for (const [reason] of waits)
      expect(practiceResumeAt(new Error(reason), now)).toBe(
        new Date(now.getTime() + 30 * 60_000).toISOString(),
      );
  });
});
