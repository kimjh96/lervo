import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

import {
  applyDocumentNormalizationPlan,
  applyKnowledgeInstructionBridgePlan,
  compileConfiguredDocumentNormalizationCandidate,
  createDocumentNormalizationPlan,
  createKnowledgeInstructionBridgePlan,
  lintRepositoryKnowledge,
  rebindInstructionBridgeRecord,
  sha256,
  type RepositoryDocumentNormalizationCompiler,
} from "../src/index.js";

const roots: string[] = [];
const now = new Date("2026-12-23T00:00:00.000Z");

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const normalizer: RepositoryDocumentNormalizationCompiler = {
  descriptor: {
    compilerId: "lervo.fixture.document-normalizer",
    compilerVersion: "1",
    compilerBuildId: sha256("document-normalizer-fixture"),
    provider: "codex",
    isolation: "external_no_capabilities",
  },
  normalize: async (envelope) => ({
    schemaVersion: 1,
    documents: envelope.documents.map((document) => ({
      sourcePath: document.path,
      outputs: [
        {
          path: document.path,
          content: `# Normalized instructions\n\nKeep ${document.path} current.\n`,
          coveredUnitIndexes: document.sourceUnits.map((unit) => unit.index),
        },
      ],
    })),
    telemetry: {
      filesystemReads: 0,
      filesystemWrites: 0,
      shellProcesses: 0,
      networkRequests: 0,
      externalActions: 0,
      toolCalls: 0,
      complete: true,
    },
  }),
};

/** A repository whose Claude entrypoint is bridged, and the path of its bridge record. */
async function bridgedRepository(): Promise<{ root: string; recordPath: string }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-instruction-bridge-rebinding-"));
  roots.push(root);
  await writeFile(resolve(root, "AGENTS.md"), "# Agent instructions\n\nCanonical policy.\n");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_bridge_rebinding", now }));
  await mkdir(resolve(root, "docs/operations"), { recursive: true });
  await writeFile(resolve(root, "docs/operations/alpha.md"), "# Alpha\n\nOriginal.\n");
  const plan = await createKnowledgeInstructionBridgePlan({
    repositoryRoot: root,
    provider: "claude",
  });
  await applyKnowledgeInstructionBridgePlan({
    plan,
    approvedOperationId: plan.operationId,
    approvedHash: plan.approvalHash,
    now,
    recordApplied: () => undefined,
  });
  return { root, recordPath: plan.bridgeRecordPath };
}

async function normalizationOf(root: string, sourcePath: string) {
  const candidate = await compileConfiguredDocumentNormalizationCandidate({
    repositoryRoot: root,
    compiler: normalizer,
    signal: new AbortController().signal,
    sourcePaths: [sourcePath],
  });
  const plan = await createDocumentNormalizationPlan({ repositoryRoot: root, candidate, now });
  return { candidate, plan };
}

describe("instruction bridge rebinding (ADR-0912)", () => {
  it("rewrites a bridged entrypoint and its record in one apply", async () => {
    const { root, recordPath } = await bridgedRepository();
    const before = parse(await readFile(resolve(root, recordPath), "utf8"));
    const { candidate, plan } = await normalizationOf(root, "AGENTS.md");

    let duringApply: string[] | null = null;
    await applyDocumentNormalizationPlan({
      plan,
      candidate,
      approvals: plan.items.map(({ operationId, approvalHash }) => ({ operationId, approvalHash })),
      now,
      // The convergence stage lints and runs the repository suite at this point.
      recordApplied: async () => {
        duringApply = (
          await lintRepositoryKnowledge(root, { allowTransactionPlanId: plan.planId })
        ).issues.map((issue) => issue.code);
      },
    });

    expect(duringApply).not.toBeNull();
    expect(duringApply).not.toContain("instruction_bridge_binding_stale");
    const agents = await readFile(resolve(root, "AGENTS.md"));
    expect(agents.toString("utf8")).toContain("# Normalized instructions");
    expect(parse(await readFile(resolve(root, recordPath), "utf8"))).toEqual({
      ...before,
      canonical: { ...before.canonical, contentHash: sha256(agents) },
    });
  });

  it("restores the record with the entrypoint when the apply is refused", async () => {
    const { root, recordPath } = await bridgedRepository();
    const before = await Promise.all(
      ["AGENTS.md", recordPath].map((path) => readFile(resolve(root, path), "utf8")),
    );
    const { candidate, plan } = await normalizationOf(root, "AGENTS.md");
    await expect(
      applyDocumentNormalizationPlan({
        plan,
        candidate,
        approvals: plan.items.map(({ operationId, approvalHash }) => ({
          operationId,
          approvalHash,
        })),
        now,
        recordApplied: () => Promise.reject(new Error("the repository suite failed")),
      }),
    ).rejects.toThrow();
    expect(
      await Promise.all(
        ["AGENTS.md", recordPath].map((path) => readFile(resolve(root, path), "utf8")),
      ),
    ).toEqual(before);
  });

  it("leaves the record out of a plan that rewrites no entrypoint", async () => {
    const { root, recordPath } = await bridgedRepository();
    const { plan } = await normalizationOf(root, "docs/operations/alpha.md");
    expect(plan.operations.map((operation) => operation.path)).not.toContain(recordPath);
  });

  it("rebinds only a valid record whose entrypoints exist and changed", async () => {
    const { root, recordPath } = await bridgedRepository();
    const bytes = await readFile(resolve(root, recordPath));
    const record = parse(bytes.toString("utf8"));
    const bound = new Map<string, string>([
      ["AGENTS.md", record.canonical.contentHash],
      ["CLAUDE.md", record.target.contentHash],
    ]);
    const changed = new Map([...bound, ["AGENTS.md", sha256("changed")]]);
    const rebind = (value: Uint8Array, hashes: Map<string, string>) =>
      rebindInstructionBridgeRecord(value, (path) => hashes.get(path) ?? null);
    expect(rebind(bytes, bound)).toBeNull();
    expect(rebind(bytes, new Map([["AGENTS.md", sha256("changed")]]))).toBeNull();
    expect(rebind(new TextEncoder().encode("schemaVersion: 2\n"), changed)).toBeNull();
    expect(parse(rebind(bytes, changed)!)).toEqual({
      ...record,
      canonical: { ...record.canonical, contentHash: sha256("changed") },
    });
  });
});
