import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import {
  canonicalJson,
  createDurableInstructionCandidate,
  createDurableInstructionPlan,
  durableInstructionCatalogDigest,
  listDurableInstructionCandidates,
  sha256,
  storeDurableInstructionCandidate,
  type GroundedDurableInstruction,
} from "@lervo/repository-knowledge";
import {
  instructionHeldAtIntake,
  readInstructionApplyFailures,
  restoreUncommittedRuleDeletions,
} from "@lervo/repository-knowledge-runtime";
import { readEffectNotices } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";

import {
  applyDurableInstructionCandidate,
  LERVO_INSTRUCTION_SETTLER,
} from "../src/durable-instruction-apply.js";
import { applyStoredInstructionCandidates } from "../src/durable-instruction-auto-apply.js";
import { inspectInstructionCatalog } from "../src/instruction-catalog.js";
import {
  instructionCaptureAttentionItems,
  instructionCaptureCompactLines,
} from "../src/instruction-capture-attention.js";
import { readInstructionCaptureAttention } from "../src/instruction-capture-attention-read.js";
import { formatLearnedNotice } from "../src/learned-notice-format.js";
import { projectLearnedNotice } from "../src/learned-notice-projection.js";
import { runCli } from "../src/main.js";

const execute = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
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

/**
 * Narrows the owner-rule folder to the repository's ordinary directory limit, the narrowest an
 * override may state, and fills it with notes. The hold under test is the folder's, whatever its
 * bound: a repository override may narrow the folder, never widen it (ADR-0684).
 */
async function fillNarrowedRuleFolder(root: string): Promise<{ generated: string; limit: number }> {
  const layoutFile = resolve(root, ".lervo/knowledge/document-layout.yaml");
  const layout = parse(await readFile(layoutFile, "utf8")) as {
    documentPolicy: {
      capacity: {
        maxDirectDocuments: number;
        maxDocumentBearingChildDirectories: number;
        overrides: unknown[];
      };
    };
  };
  const { capacity } = layout.documentPolicy;
  const limit = capacity.maxDirectDocuments;
  capacity.overrides.push({
    scopePath: "docs/instructions/generated",
    role: "generated_reference",
    maxDirectDocuments: limit,
    maxDocumentBearingChildDirectories: capacity.maxDocumentBearingChildDirectories,
  });
  await writeFile(layoutFile, stringify(layout));
  const generated = resolve(root, "docs/instructions/generated");
  await mkdir(generated, { recursive: true });
  for (let index = 0; index < limit; index += 1)
    await writeFile(
      resolve(generated, `note-${String(index).padStart(2, "0")}.md`),
      `# Note ${index}\n\nKeep this note.\n`,
    );
  return { generated, limit };
}

async function hubHost(role: "owner" | "waiting_owner") {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-instruction-owner-apply-"));
  roots.push(root);
  await writeFile(
    resolve(root, "AGENTS.md"),
    "# Agent instructions\n\nUse repository knowledge.\n",
  );
  const quiet = { cwd: root, stdout: () => undefined, stderr: () => undefined };
  expect(await runCli(["init"], quiet)).toBe(0);
  const git = (...args: string[]) =>
    execute("git", [
      "-C",
      root,
      "-c",
      "user.name=Owner",
      "-c",
      "user.email=o@lervo.invalid",
      ...args,
    ]);
  await git("init", "-q", "-b", "main");
  await git("add", "-A");
  await git("commit", "-q", "-m", "fixture");
  await mkdir(resolve(root, ".lervo/state/knowledge"), { recursive: true });
  await writeFile(
    resolve(root, ".lervo/state/knowledge/convergence-owner-host.json"),
    JSON.stringify({
      schemaVersion: 1,
      hostId: `hst_${(role === "owner" ? "b" : "a").repeat(32)}`,
      hostLabel: role === "owner" ? "wsl" : "mac",
      coordination: {
        mode: "hub",
        hub: {
          baseUrl: "https://hub.lervo.invalid",
          bearerTokenFile: "/nonexistent/lervo-hub-token",
          destinationId: "hub-main",
          hubIdentityHash: `sha256:${"9".repeat(64)}`,
        },
      },
    }),
  );
  await writeFile(
    resolve(root, ".lervo/state/knowledge/convergence-owner.json"),
    JSON.stringify({
      schemaVersion: 1,
      recordedHolderKey: null,
      verdict: {
        role,
        reason: role === "owner" ? "lease_granted" : "convergence_owner_elsewhere",
        mode: "hub",
        hostHash: `sha256:${"1".repeat(64)}`,
        hostLabel: role === "owner" ? "wsl" : "mac",
        holder:
          role === "owner"
            ? null
            : {
                hostHash: `sha256:${"2".repeat(64)}`,
                label: "wsl",
                generation: 3,
                expiresAt: null,
              },
        validUntil: role === "owner" ? new Date(Date.now() + 600_000).toISOString() : null,
        wakeAt: null,
        grantedAt: null,
        yieldUntil: null,
        observedAt: new Date().toISOString(),
      },
    }),
  );
  const catalog = await inspectInstructionCatalog({
    repositoryRoot: root,
    supplementalSources: [],
  });
  const storage = await openProjectStorage(root);
  const projectId = storage.manifest.projectId;
  await storage.close();
  const plan = await createDurableInstructionPlan({
    repositoryRoot: root,
    projectId,
    requestDigest: sha256("owner turn"),
    resolverResultDigest: `sha256:${"e".repeat(64)}`,
    instruction,
  });
  const candidate = await storeDurableInstructionCandidate({
    repositoryRoot: root,
    candidate: createDurableInstructionCandidate({
      plan,
      provider: "claude",
      sourceSnapshotId: catalog.sourceSnapshotId,
      instruction,
      now: new Date(),
      instructionCatalogDigest: durableInstructionCatalogDigest(
        catalog.semanticCatalog.canonicalInstructions.entries,
      ),
      capture: { source: "terminal_prompt", captureId: `kcap_${"3".repeat(24)}` },
    }),
  });
  return { root, candidate, git };
}

/** A repository with no Hub coordination: candidates are applied, and withdrawn, here alone. */
async function singleHost(root: string): Promise<void> {
  await rm(resolve(root, ".lervo/state/knowledge/convergence-owner-host.json"), { force: true });
}

async function storeOwnerStatedCandidate(
  root: string,
  statement: GroundedDurableInstruction,
  restates?: string,
) {
  const catalog = await inspectInstructionCatalog({
    repositoryRoot: root,
    supplementalSources: [],
  });
  const storage = await openProjectStorage(root);
  const projectId = storage.manifest.projectId;
  await storage.close();
  const plan = await createDurableInstructionPlan({
    repositoryRoot: root,
    projectId,
    requestDigest: sha256(statement.statement!),
    resolverResultDigest: `sha256:${"f".repeat(64)}`,
    instruction: statement,
    ...(restates === undefined ? {} : { restates }),
  });
  return storeDurableInstructionCandidate({
    repositoryRoot: root,
    candidate: createDurableInstructionCandidate({
      plan,
      provider: "claude",
      sourceSnapshotId: catalog.sourceSnapshotId,
      instruction: statement,
      now: new Date(),
      instructionCatalogDigest: durableInstructionCatalogDigest(
        catalog.semanticCatalog.canonicalInstructions.entries,
      ),
      capture: { source: "terminal_prompt", captureId: `kcap_${"4".repeat(24)}` },
      ...(restates === undefined ? {} : { restates }),
    }),
  });
}

describe("applying captured owner rules under the convergence owner lease (ADR-0467)", () => {
  it("refuses apply on a non-owner host and names the owner", async () => {
    const mac = await hubHost("waiting_owner");
    await expect(
      applyDurableInstructionCandidate({
        repositoryRoot: mac.root,
        candidateId: mac.candidate.candidateId,
        now: new Date(),
      }),
    ).rejects.toThrow(
      "The rule stays stored, and the knowledge resident applies it here once this host owns convergence again",
    );
    expect(await listDurableInstructionCandidates(mac.root)).toHaveLength(1);
    const lines = instructionCaptureCompactLines(await readInstructionCaptureAttention(mac.root));
    expect(lines.join("\n")).toContain(
      "1 instruction candidate awaits automatic apply on the convergence owner host (wsl)",
    );
  });

  it("applies on the owner and commits the rule as Lervo Knowledge for publication", async () => {
    const wsl = await hubHost("owner");
    const receipt = await applyDurableInstructionCandidate({
      repositoryRoot: wsl.root,
      candidateId: wsl.candidate.candidateId,
      now: new Date(),
    });
    expect(receipt.commitHash).toMatch(/^[a-f0-9]{40,64}$/u);
    const { stdout: log } = await wsl.git("log", "-1", "--format=%an%n%B");
    expect(log).toContain("Lervo Knowledge");
    expect(log).toContain("docs: apply an owner rule");
    expect(log).toContain(`Lervo-Instruction-Candidate: ${wsl.candidate.candidateId}`);
    expect(log).toContain("Lervo-Convergence-Host:");
    expect(await readFile(resolve(wsl.root, wsl.candidate.targetPath), "utf8")).toContain(
      instruction.statement!,
    );
    // ADR-0694: the applied candidate leaves the queue; no Hub exchange records it.
    expect(await listDurableInstructionCandidates(wsl.root)).toEqual([]);
  });

  it("commits a replacement and the replaced rule's deletion together", async () => {
    const wsl = await hubHost("owner");
    await applyStoredInstructionCandidates({ repositoryRoot: wsl.root, now: () => new Date() });
    await storeOwnerStatedCandidate(wsl.root, {
      ...instruction,
      authority: "inferred",
      risk: "high",
      operation: "replace",
      conflict: "possible",
      statement: `Resolve Mac and WSL conflicts in the sync mechanism, never by parking a host; this replaces ${wsl.candidate.ruleId}.`,
      replaces: [wsl.candidate.targetPath],
    });
    expect(
      await applyStoredInstructionCandidates({ repositoryRoot: wsl.root, now: () => new Date() }),
    ).toEqual({ applied: 1, deferred: 0 });
    const { stdout } = await wsl.git("show", "--name-status", "--format=%s", "HEAD");
    expect(stdout).toContain("docs: apply an owner rule");
    expect(stdout).toContain(`D\t${wsl.candidate.targetPath}`);
    // The deletion is named in the commit, not only missing from its diff (issue #830).
    expect((await wsl.git("log", "-1", "--format=%B")).stdout).toContain(
      `Lervo-Replaced-Rule: ${wsl.candidate.ruleId}`,
    );
    expect((await wsl.git("status", "--porcelain")).stdout).not.toContain("docs/instructions");
  });
});

describe("applying a rule that restates another under a new title (ADR-0936)", () => {
  it("commits the old rule's deletion when the first commit failed", async () => {
    const wsl = await hubHost("owner");
    await applyStoredInstructionCandidates({ repositoryRoot: wsl.root, now: () => new Date() });
    await storeOwnerStatedCandidate(
      wsl.root,
      {
        ...instruction,
        operation: "replace",
        title: "Both hosts work",
        statement: "Let each host work while a conflict is resolved.",
        replaces: [wsl.candidate.targetPath],
      },
      wsl.candidate.targetPath,
    );
    // Git refuses the commit, so the first apply writes and deletes without settling.
    const indexLock = resolve(wsl.root, ".git/index.lock");
    await writeFile(indexLock, "");
    const apply = () =>
      applyStoredInstructionCandidates({ repositoryRoot: wsl.root, now: () => new Date() });
    expect(await apply()).toEqual({ applied: 0, deferred: 1 });
    await expect(readFile(resolve(wsl.root, wsl.candidate.targetPath))).rejects.toThrow("ENOENT");
    await rm(indexLock);
    expect(await apply()).toEqual({ applied: 1, deferred: 0 });
    const { stdout } = await wsl.git("show", "--name-status", "--format=%B", "HEAD");
    expect(stdout).toContain(`D\t${wsl.candidate.targetPath}`);
    expect(stdout).toContain(`Lervo-Replaced-Rule: ${wsl.candidate.ruleId}`);
    expect(stdout).not.toContain("Lervo-Held-Replacement:");
  });
});

describe("captured owner rules that list unrelated rules as replaced (issue #830)", () => {
  it("keeps each rule it does not name and tells the owner in the commit and the notice", async () => {
    const wsl = await hubHost("owner");
    await applyStoredInstructionCandidates({ repositoryRoot: wsl.root, now: () => new Date() });
    const before = (await wsl.git("rev-parse", "HEAD")).stdout.trim();
    // As on 2026-11-30: a captured rule on another subject whose classifier listed the rule.
    await storeOwnerStatedCandidate(wsl.root, {
      ...instruction,
      title: "Two lanes",
      statement: "Exactly two lanes run on the machine; every other session holds.",
      conflict: "possible",
      replaces: [wsl.candidate.targetPath],
    });
    expect(
      await applyStoredInstructionCandidates({ repositoryRoot: wsl.root, now: () => new Date() }),
    ).toEqual({ applied: 1, deferred: 0 });
    expect(await readFile(resolve(wsl.root, wsl.candidate.targetPath), "utf8")).toContain(
      instruction.statement!,
    );
    const { stdout: body } = await wsl.git("log", "-1", "--format=%B");
    expect(body).toContain(`Lervo-Held-Replacement: ${wsl.candidate.ruleId}`);
    expect(body).not.toContain("Lervo-Replaced-Rule:");
    const notice = await projectLearnedNotice({
      root: wsl.root,
      shownThrough: before,
      now: new Date(),
    });
    expect(formatLearnedNotice(notice!)).toContain(
      `(kept ${wsl.candidate.ruleId}, not named as replaced;`,
    );
  });

  it("restores a rule an earlier apply deleted without committing the deletion", async () => {
    const wsl = await hubHost("owner");
    await applyStoredInstructionCandidates({ repositoryRoot: wsl.root, now: () => new Date() });
    await rm(resolve(wsl.root, wsl.candidate.targetPath));
    expect(
      await restoreUncommittedRuleDeletions(wsl.root, [
        wsl.candidate.targetPath,
        "docs/instructions/generated/rule_000000000000000000000000.md",
      ]),
    ).toEqual([wsl.candidate.targetPath]);
    expect(await readFile(resolve(wsl.root, wsl.candidate.targetPath), "utf8")).toContain(
      instruction.statement!,
    );
    expect((await wsl.git("status", "--porcelain")).stdout).not.toContain("docs/instructions");
  });
});

describe("applying owner-stated rules without a review command (ADR-0545)", () => {
  it("applies and commits an owner-stated candidate on the convergence owner", async () => {
    const wsl = await hubHost("owner");
    const now = new Date("2026-11-01T00:00:00Z");
    expect(
      await applyStoredInstructionCandidates({ repositoryRoot: wsl.root, now: () => now }),
    ).toEqual({ applied: 1, deferred: 0 });
    expect(await listDurableInstructionCandidates(wsl.root)).toEqual([]);
    expect(await readFile(resolve(wsl.root, wsl.candidate.targetPath), "utf8")).toContain(
      instruction.statement!,
    );
    const { stdout: log } = await wsl.git("log", "-1", "--format=%an%n%B");
    expect(log).toContain("Lervo Knowledge");
    expect(log).toContain(`Lervo-Instruction-Candidate: ${wsl.candidate.candidateId}`);
    const storage = await openProjectStorage(wsl.root);
    try {
      const applied = storage.events
        .list({ limit: 1_000 })
        .filter((event) => event.type === "knowledge.materialization.applied");
      expect(applied).toHaveLength(1);
      expect(applied[0]!.payload.approvalDigest).toBe(
        sha256(
          canonicalJson({
            candidateHash: wsl.candidate.candidateHash,
            candidateId: wsl.candidate.candidateId,
            decision: "apply",
            settledBy: LERVO_INSTRUCTION_SETTLER,
          }),
        ),
      );
    } finally {
      await storage.close();
    }
    expect(await listDurableInstructionCandidates(wsl.root)).toEqual([]);
    // A second cycle finds nothing left to apply.
    expect(
      await applyStoredInstructionCandidates({ repositoryRoot: wsl.root, now: () => now }),
    ).toEqual({ applied: 0, deferred: 0 });
  });

  it("leaves candidates untouched on a host that does not own convergence", async () => {
    const mac = await hubHost("waiting_owner");
    expect(
      await applyStoredInstructionCandidates({
        repositoryRoot: mac.root,
        now: () => new Date(),
      }),
    ).toEqual({ applied: 0, deferred: 0 });
    expect(await listDurableInstructionCandidates(mac.root)).toHaveLength(1);
  });

  it("applies a candidate after the instruction catalog changed (ADR-0561)", async () => {
    const wsl = await hubHost("owner");
    await mkdir(resolve(wsl.root, "docs/instructions"), { recursive: true });
    await writeFile(
      resolve(wsl.root, "docs/instructions/review.md"),
      "# Review\n\nReview every change before merge.\n",
    );
    await wsl.git("add", "-A");
    await wsl.git("commit", "-q", "-m", "add an instruction");
    expect(
      await applyStoredInstructionCandidates({
        repositoryRoot: wsl.root,
        now: () => new Date(),
      }),
    ).toEqual({ applied: 1, deferred: 0 });
    expect(await listDurableInstructionCandidates(wsl.root)).toEqual([]);
  });
});

describe("owner-stated rules the document layout refuses (#762)", () => {
  it("parks nothing: a capacity refusal is attempted again every cycle (ADR-0687, B5)", async () => {
    const wsl = await hubHost("owner");
    const { generated } = await fillNarrowedRuleFolder(wsl.root);
    await wsl.git("add", "-A");
    await wsl.git("commit", "-q", "-m", "fill the generated rule directory");
    const start = Date.parse("2026-11-30T00:00:00Z");
    const apply = (minutes: number) =>
      applyStoredInstructionCandidates({
        repositoryRoot: wsl.root,
        now: () => new Date(start + minutes * 60_000),
      });
    const failure = async () =>
      (await readInstructionApplyFailures(wsl.root)).get(wsl.candidate.candidateId);

    expect(await apply(0)).toEqual({ applied: 0, deferred: 1 });
    expect(await failure()).toEqual({
      code: "document_directory_file_capacity_exceeded",
      firstFailedAt: "2026-11-30T00:00:00.000Z",
      lastFailedAt: "2026-11-30T00:00:00.000Z",
      attempts: 1,
      // #834: the folder-full hold began with this refusal.
      capacityHoldSince: "2026-11-30T00:00:00.000Z",
    });

    // The same layout refuses it again, and the next cycle still attempts it: nothing parks.
    expect(await apply(5)).toEqual({ applied: 0, deferred: 1 });
    expect(await failure()).toEqual({
      code: "document_directory_file_capacity_exceeded",
      firstFailedAt: "2026-11-30T00:00:00.000Z",
      lastFailedAt: "2026-11-30T00:05:00.000Z",
      attempts: 2,
      capacityHoldSince: "2026-11-30T00:00:00.000Z",
    });

    // Freeing a slot lets the very next cycle apply the rule.
    await rm(resolve(generated, "note-00.md"));
    await wsl.git("add", "-A");
    await wsl.git("commit", "-q", "-m", "free a slot");
    expect(await apply(6)).toEqual({ applied: 1, deferred: 0 });
    expect(await failure()).toBeUndefined();
    expect(await listDurableInstructionCandidates(wsl.root)).toEqual([]);
  });

  it("tells the recorder once that a rule is held at the limit, and lets it be withdrawn (#834)", async () => {
    const wsl = await hubHost("owner");
    const { limit } = await fillNarrowedRuleFolder(wsl.root);
    await wsl.git("add", "-A");
    await wsl.git("commit", "-q", "-m", "fill the generated rule directory");
    const start = Date.parse("2026-11-30T00:00:00Z");
    const apply = (minutes: number) =>
      applyStoredInstructionCandidates({
        repositoryRoot: wsl.root,
        now: () => new Date(start + minutes * 60_000),
      });
    const { candidateId } = wsl.candidate;
    const held = async () =>
      (await readEffectNotices(wsl.root)).filter(
        (notice) => notice.effect === "owner_rule_hold_at_folder_limit",
      );

    expect(await apply(0)).toEqual({ applied: 0, deferred: 1 });
    // A continuing hold is reported once, after the fact, with the limit and the count.
    expect(await apply(61)).toEqual({ applied: 0, deferred: 1 });
    const notices = await held();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      targets: [candidateId, wsl.candidate.ruleId],
      undo: `lervo knowledge instruction withdraw ${candidateId}`,
    });
    expect(notices[0]!.reason).toContain(`holds ${limit} rules against its limit of ${limit}`);
    expect(
      formatLearnedNotice(
        (await projectLearnedNotice({
          root: wsl.root,
          shownThrough: null,
          now: new Date(start + 62 * 60_000),
        }))!,
      ),
    ).toContain("applied owner rule hold at folder limit");

    // Attention says the rule is held, not in force, instead of only waiting.
    const attention = await readInstructionCaptureAttention(wsl.root);
    const [item] = instructionCaptureAttentionItems(attention);
    expect(item!.instruction).toContain("Held, not in force");
    expect(instructionCaptureCompactLines(attention, false).join("\n")).toContain(
      `1 held, not in force, because the owner-rule folder is at its limit of ${limit}`,
    );

    // ADR-0694: one host keeps the only copy, so withdrawing works whatever the owner file names:
    // it takes the candidate out of the queue, keeps its bytes, and is undone.
    const quiet = { cwd: wsl.root, stdout: () => undefined, stderr: () => undefined };
    expect(await runCli(["knowledge", "instruction", "withdraw", candidateId], quiet)).toBe(0);
    expect(await listDurableInstructionCandidates(wsl.root)).toEqual([]);
    expect((await readEffectNotices(wsl.root)).map((notice) => notice.effect)).toContain(
      "owner_rule_candidate_withdrawal",
    );
    expect(
      await runCli(["knowledge", "instruction", "withdraw", candidateId, "--restore"], quiet),
    ).toBe(0);
    const [restored] = await listDurableInstructionCandidates(wsl.root);
    expect(restored?.candidateHash).toBe(wsl.candidate.candidateHash);
    // Nothing is withdrawn any more, so a second restore has nothing to put back.
    expect(
      await runCli(["knowledge", "instruction", "withdraw", candidateId, "--restore"], quiet),
    ).toBe(1);
  });

  it("reports a hold that begins after another failure, even after a notice was shown (#834)", async () => {
    const wsl = await hubHost("owner");
    const { candidateId } = wsl.candidate;
    // At T0 the candidate failed for another reason, and its failure record keeps that start.
    await mkdir(resolve(wsl.root, ".lervo/state/knowledge"), { recursive: true });
    await writeFile(
      resolve(wsl.root, ".lervo/state/knowledge/instruction-apply-failures.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        failures: {
          [candidateId]: {
            code: "knowledge_output_commit_pending",
            firstFailedAt: "2026-11-30T00:00:00.000Z",
            lastFailedAt: "2026-11-30T00:00:00.000Z",
            attempts: 1,
          },
        },
      })}\n`,
    );
    await fillNarrowedRuleFolder(wsl.root);
    await wsl.git("add", "-A");
    await wsl.git("commit", "-q", "-m", "fill the generated rule directory");
    // At T2 the full folder refuses it; a learned notice was shown at T1, between the two.
    expect(
      await applyStoredInstructionCandidates({
        repositoryRoot: wsl.root,
        now: () => new Date("2026-11-30T02:00:00.000Z"),
      }),
    ).toEqual({ applied: 0, deferred: 1 });
    expect((await readInstructionApplyFailures(wsl.root)).get(candidateId)).toMatchObject({
      code: "document_directory_file_capacity_exceeded",
      firstFailedAt: "2026-11-30T00:00:00.000Z",
      capacityHoldSince: "2026-11-30T02:00:00.000Z",
    });
    const notice = await projectLearnedNotice({
      root: wsl.root,
      shownThrough: null,
      noticesShownThrough: "2026-11-30T01:00:00.000Z",
      now: new Date("2026-11-30T02:05:00.000Z"),
    });
    expect(formatLearnedNotice(notice!)).toContain("applied owner rule hold at folder limit");
  });

  it("refuses to withdraw a rule an apply wrote while its commit is pending (#834)", async () => {
    const wsl = await hubHost("owner");
    await singleHost(wsl.root);
    const { candidateId, ruleId } = wsl.candidate;
    // A Git lock makes the rule commit fail after the apply wrote and recorded the rule.
    const lock = resolve(wsl.root, ".git/index.lock");
    await writeFile(lock, "");
    expect(
      await applyStoredInstructionCandidates({ repositoryRoot: wsl.root, now: () => new Date() }),
    ).toEqual({ applied: 0, deferred: 1 });
    await rm(lock);
    const stderr: string[] = [];
    expect(
      await runCli(["knowledge", "instruction", "withdraw", candidateId], {
        cwd: wsl.root,
        stdout: () => undefined,
        stderr: (message) => stderr.push(message),
      }),
    ).toBe(1);
    expect(stderr.join("")).toContain(`lervo knowledge instruction retire ${ruleId}`);
    expect(
      (await listDurableInstructionCandidates(wsl.root)).map((item) => item.candidateId),
    ).toEqual([candidateId]);
  });

  it("does not offer retire for a candidate that repeats a rule already in force (#834)", async () => {
    const wsl = await hubHost("owner");
    await singleHost(wsl.root);
    const { candidateId, targetPath, proposedMarkdown } = wsl.candidate;
    await mkdir(resolve(wsl.root, "docs/instructions/generated"), { recursive: true });
    await writeFile(resolve(wsl.root, targetPath), proposedMarkdown);
    const stderr: string[] = [];
    expect(
      await runCli(["knowledge", "instruction", "withdraw", candidateId], {
        cwd: wsl.root,
        stdout: () => undefined,
        stderr: (message) => stderr.push(message),
      }),
    ).toBe(1);
    expect(stderr.join("")).toContain("already in force with this text");
    expect(stderr.join("")).not.toContain("retire the rule");
    expect(await listDurableInstructionCandidates(wsl.root)).toHaveLength(1);
  });

  it("says a rule is held at intake only when it would add a file to the full folder (#834)", async () => {
    const wsl = await hubHost("owner");
    const { limit } = await fillNarrowedRuleFolder(wsl.root);
    const adds = wsl.candidate;
    expect(await instructionHeldAtIntake(wsl.root, adds)).toEqual({
      limit,
      ruleCount: limit,
    });
    for (const operation of ["replace", "remove"] as const)
      expect(
        await instructionHeldAtIntake(wsl.root, {
          ...adds,
          instruction: { ...adds.instruction, operation },
        }),
      ).toBeNull();
    // A rule that updates its existing file adds none.
    await writeFile(resolve(wsl.root, adds.targetPath), "# Earlier text\n");
    expect(await instructionHeldAtIntake(wsl.root, adds)).toBeNull();
  });

  // Five commits and four apply passes on a Hub-coordinated host: slow under a full parallel run.
  it(
    "attempts a refused rule again after another rule applied in the same pass",
    { timeout: 30_000 },
    async () => {
      const wsl = await hubHost("owner");
      await storeOwnerStatedCandidate(wsl.root, {
        ...instruction,
        title: "Implement directly",
        statement: "Claude implements Lervo changes directly and uses Codex only for review.",
      });
      const { generated } = await fillNarrowedRuleFolder(wsl.root);
      const commit = async (message: string) => {
        await wsl.git("add", "-A");
        await wsl.git("commit", "-q", "-m", message);
      };
      await commit("fill the generated rule directory");
      const start = Date.parse("2026-11-30T00:00:00Z");
      const apply = (minutes: number) =>
        applyStoredInstructionCandidates({
          repositoryRoot: wsl.root,
          now: () => new Date(start + minutes * 60_000),
        });

      // Both are refused while the folder is full.
      expect(await apply(0)).toEqual({ applied: 0, deferred: 2 });
      const refused = await readInstructionApplyFailures(wsl.root);
      expect([...refused.values()].map((failure) => failure.attempts)).toEqual([1, 1]);

      // One slot frees: the first candidate applies and fills it, so the second meets a full folder
      // again. Nothing parks it: it was attempted, and its refusal counts a second attempt.
      await rm(resolve(generated, "note-00.md"));
      await commit("free one slot");
      expect(await apply(5)).toEqual({ applied: 1, deferred: 1 });
      const [waiting] = await listDurableInstructionCandidates(wsl.root);
      expect(
        (await readInstructionApplyFailures(wsl.root)).get(waiting!.candidateId),
      ).toMatchObject({
        code: "document_directory_file_capacity_exceeded",
        attempts: 2,
        lastFailedAt: "2026-11-30T00:05:00.000Z",
      });

      // A second freed slot lets the next pass apply it.
      await rm(resolve(generated, "note-01.md"));
      await commit("free another slot");
      expect(await apply(10)).toEqual({ applied: 1, deferred: 0 });
      expect(await listDurableInstructionCandidates(wsl.root)).toEqual([]);
      expect(await readInstructionApplyFailures(wsl.root)).toEqual(new Map());
    },
  );
});

describe("owner-stated rules that arrive together or meet a failed commit (ADR-0545)", () => {
  it("applies two candidates judged against the same catalog in one cycle", async () => {
    const wsl = await hubHost("owner");
    await storeOwnerStatedCandidate(wsl.root, {
      ...instruction,
      title: "Implement directly",
      statement: "Claude implements Lervo changes directly and uses Codex only for review.",
    });
    expect(await listDurableInstructionCandidates(wsl.root)).toHaveLength(2);
    expect(
      await applyStoredInstructionCandidates({
        repositoryRoot: wsl.root,
        now: () => new Date(),
      }),
    ).toEqual({ applied: 2, deferred: 0 });
    expect(await listDurableInstructionCandidates(wsl.root)).toEqual([]);
    const { stdout: log } = await wsl.git("log", "-2", "--format=%an");
    expect(log.trim().split("\n")).toEqual(["Lervo Knowledge", "Lervo Knowledge"]);
  });

  it("keeps the candidate until the rule commit exists, then settles it on retry", async () => {
    const wsl = await hubHost("owner");
    const lock = resolve(wsl.root, ".git/index.lock");
    await writeFile(lock, "");
    expect(
      await applyStoredInstructionCandidates({
        repositoryRoot: wsl.root,
        now: () => new Date(),
      }),
    ).toEqual({ applied: 0, deferred: 1 });
    expect(await listDurableInstructionCandidates(wsl.root)).toHaveLength(1);
    await rm(lock);
    expect(
      await applyStoredInstructionCandidates({
        repositoryRoot: wsl.root,
        now: () => new Date(),
      }),
    ).toEqual({ applied: 1, deferred: 0 });
    expect(await listDurableInstructionCandidates(wsl.root)).toEqual([]);
    const { stdout: log } = await wsl.git("log", "-1", "--format=%an%n%B");
    expect(log).toContain(`Lervo-Instruction-Candidate: ${wsl.candidate.candidateId}`);
  });
});
