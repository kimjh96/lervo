import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, expect, it } from "vitest";

import { CONVERGENCE_CALLS_PER_TURN } from "../src/convergence-turn-calls.js";
import { convergenceDelegationPlanHash } from "../src/delegation.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";

const execute = promisify(execFile);
const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const MAXIMUM_BATCH_DOCUMENTS = 3;

/** The delegation with the given batch size, reviewed as its new plan. */
async function delegateBatchesOf(root: string, maximumDocuments: number): Promise<void> {
  const file = resolve(root, ".lervo/knowledge/convergence-delegation.json");
  const { review, contentHash: _hash, ...previous } = JSON.parse(await readFile(file, "utf8"));
  const plan = {
    ...previous,
    resourceCeilings: { ...previous.resourceCeilings, maximumDocuments },
  };
  await writeFile(
    file,
    JSON.stringify({
      ...plan,
      review: { ...review, planHash: convergenceDelegationPlanHash(plan) },
    }),
  );
}

async function commitPath(root: string, path: string, message: string): Promise<void> {
  const author = ["-c", "user.name=Test", "-c", "user.email=test@lervo.invalid"];
  await execute("git", ["-C", root, "add", path]);
  await execute("git", ["-C", root, ...author, "commit", "-m", message, "--", path]);
}

/** Teammates' work reaches the repository as commits, so the document only waits to be normalized. */
async function commitDocument(root: string, name: string): Promise<void> {
  const path = `docs/specs/${name}.md`;
  await writeFile(resolve(root, path), `# Topic\n\nThe requirement ${name} stays local.\n`);
  await commitPath(root, path, `add ${name}`);
}

/**
 * The first turn's lifecycle work changes AGENTS.md in the view. The owner takes that proposal:
 * a change left uncommitted would be assessed again before every normalization turn (ADR-0901).
 */
async function takeInstructionProposal(root: string): Promise<void> {
  const { stdout } = await execute("git", ["-C", root, "diff", "--name-only", "HEAD"]);
  if (stdout.split("\n").includes("AGENTS.md"))
    await commitPath(root, "AGENTS.md", "take the instruction proposal");
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

/** A repository whose waiting documents fill one batch, so what arrives later waits behind it. */
async function repositoryWithBacklog(): Promise<Fixture> {
  const f = await fixture(true);
  fixtures.push(f);
  await delegateBatchesOf(f.root, MAXIMUM_BATCH_DOCUMENTS);
  for (let index = 1; index < MAXIMUM_BATCH_DOCUMENTS; index++)
    await commitDocument(f.root, `backlog-${index}`);
  return f;
}

/** The provider calls the fixture's executable answered so far. */
async function answeredCalls(f: Fixture): Promise<number> {
  const log = await readFile(f.log, "utf8").catch(() => "");
  return log.trim().split("\n").filter(Boolean).length;
}

function currentStages(f: Fixture, stage: string): number {
  return f.events
    .list({ limit: 1_000, types: ["repository.knowledge.stage.recorded"] })
    .filter((event) => event.payload.stage === stage && event.payload.state === "current").length;
}

/**
 * Runs turns until a batch is applied, at most `turns`. A document is committed before each, and
 * another repository always waits. Returns the calls each turn made.
 */
async function turnsUntilApplied(
  f: Fixture,
  turns: number,
  resident: { convergenceCalls?: number; liveWork?: boolean } = {},
): Promise<number[]> {
  const callsPerTurn: number[] = [];
  for (let turn = 0; turn < turns && currentStages(f, "normalization_apply") === 0; turn++) {
    await takeInstructionProposal(f.root);
    await commitDocument(f.root, `z-added-${turn}`);
    const before = await answeredCalls(f);
    await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: `moving-${turn}`,
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      maximumProviderCallsPerTurn: 1,
      ...(resident.convergenceCalls === undefined
        ? {}
        : { maximumConvergenceCallsPerTurn: resident.convergenceCalls }),
      liveWorkPending: async () => resident.liveWork ?? false,
      shouldYield: async () => true,
    });
    callsPerTurn.push((await answeredCalls(f)) - before);
  }
  return callsPerTurn;
}

// From 2026-11-28 to 2026-12-23 no document was normalized: the repository changed between any two
// turns, and each turn gave way before its results outlived the change (pli_1d310a0f).
it(
  "normalizes a document although the repository changes before every turn and another one waits (ADR-0901)",
  { timeout: 180_000 },
  async () => {
    const f = await repositoryWithBacklog();
    const callsPerTurn = await turnsUntilApplied(f, 6);
    expect(currentStages(f, "normalization_apply")).toBe(1);
    expect(Math.max(...callsPerTurn)).toBe(1);
  },
);

// With one call a turn, each batch of three took three cycles of a host that ran 48 cycles of the
// repository a day, so the debt stood still (pli_518bab04).
it.each([{ liveWork: false }, { liveWork: true }])(
  "generates, reviews and applies a whole batch in one turn with the resident's calls (ADR-0978, live work: $liveWork)",
  { timeout: 180_000 },
  async ({ liveWork }) => {
    const f = await repositoryWithBacklog();
    const callsPerTurn = await turnsUntilApplied(f, 6, {
      convergenceCalls: CONVERGENCE_CALLS_PER_TURN,
      liveWork,
    });
    expect(currentStages(f, "normalization_apply")).toBe(1);
    expect(currentStages(f, "normalization_generation")).toBe(1);
    expect(callsPerTurn.at(-1)).toBe(CONVERGENCE_CALLS_PER_TURN);
    expect(Math.max(...callsPerTurn)).toBe(CONVERGENCE_CALLS_PER_TURN);
  },
);

/** The lifecycle plans the newest stage record of the repository keeps parked. */
async function parkedPlans(f: Fixture): Promise<{ path: string; reason: string }[]> {
  const latest = f.events
    .list({ limit: 1_000, types: ["repository.knowledge.stage.recorded"] })
    .filter((event) => event.payload.state === "current")
    .at(-1);
  const hash = String(latest?.payload.resultArtifactHash).slice("sha256:".length);
  const input = JSON.parse(
    new TextDecoder().decode(await f.artifacts.get(`lervo-cas://sha256/${hash}`)),
  ) as { stageData: { parkedSources?: { stage: string; path: string; reason: string }[] } };
  return (input.stageData.parkedSources ?? [])
    .filter((item) => item.stage === "lifecycle")
    .map(({ path, reason }) => ({ path, reason }));
}

// From 2026-12-25 to 2026-12-26, 29 of 33 assessment turns of one repository only parked the same
// kind of plan again: its hash changes with every commit, and the turn then gave way (pli_072e4daa).
it(
  "normalizes a document although a plan that rewrites the owner's README is new in every turn (ADR-1015)",
  { timeout: 180_000 },
  async () => {
    const f = await repositoryWithBacklog();
    const readme = "# Repository\n\nSee [the design](ARCHITECTURE.md).\n";
    await writeFile(resolve(f.root, "ARCHITECTURE.md"), "# Architecture\n\nRuntime design.\n");
    await commitPath(f.root, "ARCHITECTURE.md", "add the design");
    await writeFile(resolve(f.root, "README.md"), readme);
    await commitPath(f.root, "README.md", "name the design");

    const callsPerTurn = await turnsUntilApplied(f, 6, {
      convergenceCalls: CONVERGENCE_CALLS_PER_TURN,
    });

    expect(currentStages(f, "normalization_apply")).toBe(1);
    expect(Math.max(...callsPerTurn)).toBe(CONVERGENCE_CALLS_PER_TURN);
    expect(await parkedPlans(f)).toEqual([
      { path: "repository_layout", reason: "user_owned_content" },
    ]);
    expect(await readFile(resolve(f.root, "README.md"), "utf8")).toBe(readme);
  },
);
