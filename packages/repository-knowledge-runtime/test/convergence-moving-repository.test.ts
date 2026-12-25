import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, expect, it } from "vitest";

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

// From 2026-11-28 to 2026-12-23 no document was normalized: the repository changed between any two
// turns, and each turn gave way before its results outlived the change (pli_1d310a0f).
it(
  "normalizes a document although the repository changes before every turn and another one waits (ADR-0901)",
  { timeout: 180_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    await delegateBatchesOf(f.root, MAXIMUM_BATCH_DOCUMENTS);
    // The backlog fills the first batch, so what arrives later waits behind it as it does for a
    // repository with hundreds of documents.
    for (let index = 1; index < MAXIMUM_BATCH_DOCUMENTS; index++)
      await commitDocument(f.root, `backlog-${index}`);
    const requests = async () =>
      (await readFile(f.log, "utf8").catch(() => ""))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line).request as { task?: string; envelope?: unknown });
    const applied = () =>
      f.events
        .list({ limit: 1_000, types: ["repository.knowledge.stage.recorded"] })
        .filter(
          (event) =>
            event.payload.stage === "normalization_apply" && event.payload.state === "current",
        ).length;
    const callsPerTurn: number[] = [];
    for (let turn = 0; turn < 6 && applied() === 0; turn++) {
      await takeInstructionProposal(f.root);
      await commitDocument(f.root, `z-added-${turn}`);
      const before = (await requests()).length;
      await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: `moving-${turn}`,
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        maximumProviderCallsPerTurn: 1,
        liveWorkPending: async () => false,
        shouldYield: async () => true,
      });
      callsPerTurn.push((await requests()).length - before);
    }
    expect(applied()).toBe(1);
    expect(Math.max(...callsPerTurn)).toBe(1);
  },
);
