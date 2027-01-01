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

/** The view starts from the committed bytes again, so the same lifecycle plan is due again. */
async function putInstructionsBack(root: string): Promise<void> {
  await execute("git", ["-C", root, "checkout", "--", "AGENTS.md"]);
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

/**
 * The same once the lifecycle plan of a fresh repository is applied and taken. The turn that applies
 * it goes on to its round (ADR-1213), and would share the calls of the batch with assessing it.
 */
async function readyRepositoryWithBacklog(): Promise<Fixture> {
  const f = await repositoryWithBacklog();
  await runAutonomousKnowledgeWorker({
    storage: f.storage,
    workerId: "ready",
    provider: "claude",
    executable: f.executable,
    admissionDirectory: f.admissionDirectory,
    maximumStages: 1,
  });
  await takeInstructionProposal(f.root);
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

/** The stages that ended so far, whatever they ended with. */
function endedStages(f: Fixture): number {
  return f.events
    .list({ limit: 1_000, types: ["repository.knowledge.stage.recorded"] })
    .filter((event) => event.payload.state !== "queued").length;
}

/**
 * Runs turns until a batch is applied, at most `turns`. A document is committed before each, and
 * another repository always waits. Returns the calls each turn made.
 */
async function turnsUntilApplied(
  f: Fixture,
  turns: number,
  resident: {
    convergenceCalls?: number;
    liveWork?: boolean;
    /** The limit of its hold that each turn passes while its first convergence stage runs. */
    passes?: "share" | "bound";
    /** What becomes of the instruction change a turn leaves in the view. */
    instructions?: "taken" | "put_back";
  } = {},
): Promise<number[]> {
  const callsPerTurn: number[] = [];
  for (let turn = 0; turn < turns && currentStages(f, "normalization_apply") === 0; turn++) {
    if (resident.instructions === "put_back") await putInstructionsBack(f.root);
    else await takeInstructionProposal(f.root);
    await commitDocument(f.root, `z-added-${turn}`);
    const before = await answeredCalls(f);
    const endedBefore = endedStages(f);
    const passed = async () => endedStages(f) > endedBefore;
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
      ...(resident.passes === undefined
        ? {}
        : {
            mustYield: passed,
            yieldToUpgrade: async () => resident.passes === "bound" && (await passed()),
            yieldReason: () => "knowledge_cycle_yielded_to_waiting_repository" as const,
          }),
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
    const f = await readyRepositoryWithBacklog();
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

// From 2026-12-26T19:29Z to 2026-12-27T06:18Z, 15 turns of the Mac were cut inside a round before
// their 20 minutes were over. What they had observed and assessed was then done again (pli_518bab04).
it(
  "finishes its round although the turn's share of the slot is spent in it (ADR-1028)",
  { timeout: 180_000 },
  async () => {
    const f = await readyRepositoryWithBacklog();
    await turnsUntilApplied(f, 6, {
      convergenceCalls: CONVERGENCE_CALLS_PER_TURN,
      passes: "share",
    });
    expect(currentStages(f, "normalization_generation")).toBe(1);
    expect(currentStages(f, "normalization_apply")).toBe(1);
  },
);

it(
  "stops inside its round once the hold is past its bound (ADR-0982)",
  { timeout: 180_000 },
  async () => {
    const f = await repositoryWithBacklog();
    await turnsUntilApplied(f, 2, {
      convergenceCalls: CONVERGENCE_CALLS_PER_TURN,
      passes: "bound",
    });
    expect(endedStages(f)).toBe(2);
    expect(currentStages(f, "normalization_generation")).toBe(0);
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

// From 2026-12-30T15:37Z to 2027-01-01T07:53Z, five of five rounds of this repository applied the
// same change to AGENTS.md and gave way before they assessed anything (pli_02fe48e6).
it(
  "normalizes a document although a layout plan is applied again in every turn (ADR-1213)",
  { timeout: 180_000 },
  async () => {
    const f = await repositoryWithBacklog();
    await turnsUntilApplied(f, 3, {
      convergenceCalls: CONVERGENCE_CALLS_PER_TURN,
      instructions: "put_back",
    });
    expect(currentStages(f, "normalization_apply")).toBe(1);
  },
);
