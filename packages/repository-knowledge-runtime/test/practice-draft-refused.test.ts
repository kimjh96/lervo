import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sanitizePracticeText, sha256 } from "@lervo/repository-knowledge";
import { settlePracticeAssessment } from "../src/practice-assessment.js";
import { draftOrReviewPractice } from "../src/practice-draft.js";
import { runPracticeLearningCycle } from "../src/practice-stage.js";
import type { PracticeState } from "../src/practice-state.js";
import { PRACTICE_ROOT, readPracticeState, writePracticeState } from "../src/practice-store.js";
import { now, practice, practiceContext, work } from "./practice-fixture.js";

const mocks = vi.hoisted(() => ({ call: vi.fn(), route: vi.fn(), roots: [".agents/skills"] }));
vi.mock("../src/practice-store-materialization.js", async (load) => ({
  ...(await load<typeof import("../src/practice-store-materialization.js")>()),
  materializePracticeByRoute: mocks.route,
}));
vi.mock("../src/practice-provider.js", () => ({ callPracticeProvider: mocks.call }));
vi.mock("../src/practice-usage.js", () => ({ assessPracticeUsage: async () => false }));
vi.mock("../src/instruction-capture-assessable.js", async (load) => ({
  ...(await load<typeof import("../src/instruction-capture-assessable.js")>()),
  assessableInstructionCaptureWaits: async () => false,
}));
vi.mock("../src/practice-catalog.js", async (load) => ({
  ...(await load<typeof import("../src/practice-catalog.js")>()),
  loadPracticeCatalog: async () => ({
    complete: true,
    digest: sha256("catalog"),
    readRoots: ["*"],
    readablePaths: [],
    skills: [],
    rules: [],
  }),
}));
vi.mock("../src/delegation.js", () => ({
  loadConvergenceDelegation: async () => ({
    contentHash: "delegation",
    delegation: { normalizationRoots: mocks.roots },
  }),
  assertConvergenceDelegation: async () => ({
    normalizationRoots: mocks.roots,
    canonicalRoots: [],
  }),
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
vi.mock("../src/practice-scope.js", () => ({ requestPracticeWriteScope: vi.fn() }));

const PRIVATE = "password=fixture-credential";
const PLACEHOLDER = "One ordinary line.";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
beforeEach(() => {
  mocks.roots = [".agents/skills"];
  mocks.route.mockReset().mockResolvedValue(true);
  mocks.call.mockReset().mockImplementation(async (input: { kind: string }) => {
    if (input.kind === "assessment") return { practice };
    return input.kind === "draft"
      ? { overlap: "new", target: null, targetPath: null, practice }
      : { decision: "accept", reasonCode: "accepted" };
  });
});

/** A stored candidate whose draft holds `line`, as an earlier, looser check could have let in. */
async function stored(to: "drafted" | "reviewed_accepted", line: string) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-practice-draft-refused-"));
  roots.push(root);
  const context = practiceContext(root);
  const state = await readPracticeState(root);
  await settlePracticeAssessment({ context, state, work, value: practice, readRoots: ["*"] });
  const candidate = state.candidates[0]!;
  await draftOrReviewPractice(context, state, candidate);
  if (to === "reviewed_accepted") await draftOrReviewPractice(context, state, candidate);
  expect(candidate.state).toBe(to);
  const draft = candidate.draft!;
  candidate.draft = `${draft}\n${PLACEHOLDER}\n`;
  candidate.draftHash = sha256(`${draft}\n${line}\n`);
  if (candidate.review) candidate.review.draftHash = candidate.draftHash;
  await writePracticeState(root, state, now);
  const file = resolve(root, PRACTICE_ROOT, "state.json");
  const text = await readFile(file, "utf8");
  expect(text).toContain(PLACEHOLDER);
  await writeFile(file, text.replace(PLACEHOLDER, line), { mode: 0o600 });
  mocks.call.mockClear();
  return {
    read: () => readPracticeState(root),
    change: async (change: (state: PracticeState) => void) => {
      const next = await readPracticeState(root);
      change(next);
      await writeFile(file, JSON.stringify(next), { mode: 0o600 });
    },
    cycle: (hours: number, pending = false) =>
      runPracticeLearningCycle(
        {
          ...context,
          now: () => new Date(now.getTime() + hours * 3_600_000),
          liveWorkPending: async () => pending,
        },
        "write",
      ),
  };
}
const closed = { state: "reviewed_rejected", reason: "private_draft", draft: null };
/** The same practice observed in another work: its assessment adds the work to the candidate. */
const anotherWork = (state: PracticeState) =>
  void state.works.push({ ...work, workDigest: sha256("another work"), contextEventId: "evt_2" });

describe("a stored draft the private-text check of today refuses", () => {
  it("is a draft the check refuses", () => {
    expect(sanitizePracticeText(PRIVATE)).not.toBe(PRIVATE);
    expect(sanitizePracticeText(PLACEHOLDER)).toBe(PLACEHOLDER);
  });

  it("does not stop a cycle that waits for write roots", async () => {
    const scene = await stored("reviewed_accepted", PRIVATE);
    mocks.roots = ["docs"];
    await scene.cycle(1);
    const state = await scene.read();
    expect(state.candidates).toMatchObject([closed]);
    expect(state.funnel.at(-1)!.drops).toMatchObject({ "accepted:private_draft": 1 });
    await scene.cycle(2);
    expect((await scene.read()).funnel.at(-1)!.drops["accepted:private_draft"]).toBe(1);
    expect(mocks.route).not.toHaveBeenCalled();
  });

  it("is closed at the start of a cycle that does nothing else", async () => {
    const scene = await stored("drafted", PRIVATE);
    await scene.cycle(1, true);
    expect((await scene.read()).candidates).toMatchObject([closed]);
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it("does not throw away the assessment of the same practice in another work", async () => {
    const scene = await stored("drafted", PRIVATE);
    await scene.change(anotherWork);
    await scene.cycle(1);
    const state = await scene.read();
    expect(state.candidates).toMatchObject([closed]);
    expect(state.assessed.map((entry) => entry.workDigest)).toContain(sha256("another work"));
    await scene.cycle(2);
    // Kept, the assessment is not bought again.
    expect(mocks.call.mock.calls.map(([input]) => input.kind)).toEqual(["assessment"]);
  });
});

describe("a stored draft the check still allows", () => {
  it("waits for write roots as accepted", async () => {
    const scene = await stored("reviewed_accepted", PLACEHOLDER);
    mocks.roots = ["docs"];
    await scene.cycle(1);
    expect((await scene.read()).candidates).toMatchObject([
      {
        state: "reviewed_accepted",
        reason: "publication_authority_missing",
        draft: expect.stringContaining(PLACEHOLDER),
      },
    ]);
  });

  it("stays a draft when its practice is seen in another work", async () => {
    const scene = await stored("drafted", PLACEHOLDER);
    await scene.change(anotherWork);
    await scene.cycle(1);
    expect((await scene.read()).candidates).toMatchObject([
      {
        state: "drafted",
        workDigests: [work.workDigest, sha256("another work")],
        draft: expect.stringContaining(PLACEHOLDER),
      },
    ]);
  });
});
