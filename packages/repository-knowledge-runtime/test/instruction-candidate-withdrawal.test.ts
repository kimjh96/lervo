import { rm } from "node:fs/promises";

import { readEffectNotices } from "@lervo/project";
import {
  createDurableInstructionCandidate,
  createDurableInstructionPlan,
  listDurableInstructionCandidates,
  sha256,
  storeDurableInstructionCandidate,
  type GroundedDurableInstruction,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import { ConvergenceOwnership } from "../src/convergence-owner.js";
import { withdrawInstructionCandidate } from "../src/instruction-candidate-withdrawal.js";
import { writeHostConfig } from "./convergence-owner-hosts.js";
import { fixture } from "./fixture.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const instruction: GroundedDurableInstruction = {
  disposition: "canonical",
  speechAct: "directive",
  authority: "explicit_user",
  durability: "repository",
  operation: "add",
  scope: { kind: "repository", paths: [] },
  title: "Keep both hosts available",
  statement: "Resolve Mac and WSL conflicts without restricting work to one host.",
  exceptions: [],
  risk: "low",
  conflict: "none",
  confidence: "high",
  reasonIds: [],
};

it("withdraws and restores a candidate although the owner file still names the retired Hub (ADR-0694)", async () => {
  const f = await fixture(true);
  cleanups.push(async () => {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await writeHostConfig(f.root, { hostId: `hst_${"7".repeat(32)}`, label: "mac", mode: "hub" });
  expect(
    await new ConvergenceOwnership({ storage: f.storage, provider: "claude" }).observe(),
  ).toMatchObject({ role: "unverifiable", reason: "convergence_owner_hub_retired" });
  const plan = await createDurableInstructionPlan({
    repositoryRoot: f.root,
    projectId: f.storage.manifest.projectId,
    requestDigest: sha256(instruction.statement!),
    resolverResultDigest: `sha256:${"e".repeat(64)}`,
    instruction,
  });
  const stored = await storeDurableInstructionCandidate({
    repositoryRoot: f.root,
    candidate: createDurableInstructionCandidate({
      plan,
      provider: "claude",
      sourceSnapshotId: `ksnap_${"3".repeat(24)}`,
      instruction,
      now: new Date(),
      instructionCatalogDigest: `sha256:${"4".repeat(64)}`,
      capture: { source: "terminal_prompt", captureId: `kcap_${"5".repeat(24)}` },
    }),
  });
  const { candidateId } = stored;

  await withdrawInstructionCandidate({
    repositoryRoot: f.root,
    candidateId,
    restore: false,
    now: new Date(),
  });
  expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
  expect((await readEffectNotices(f.root)).map((notice) => notice.effect)).toContain(
    "owner_rule_candidate_withdrawal",
  );

  await withdrawInstructionCandidate({
    repositoryRoot: f.root,
    candidateId,
    restore: true,
    now: new Date(),
  });
  const [restored] = await listDurableInstructionCandidates(f.root);
  expect(restored?.candidateHash).toBe(stored.candidateHash);
});
