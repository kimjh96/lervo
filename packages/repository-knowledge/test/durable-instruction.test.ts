import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { check, resolveConfig } from "prettier";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyDurableInstructionPlan,
  createDurableInstructionPlan,
  durableInstructionCatalogEntry,
  recoverKnowledgeMaterialization,
  repositoryInstructionRouteBlock,
} from "../src/index.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-durable-instruction-"));
  roots.push(root);
  await applyInitPlan(
    await createInitPlan({
      root,
      projectId: "prj_durable_instruction",
      now: new Date("2026-08-30T00:00:00.000Z"),
    }),
  );
  return root;
}

const canonicalInstruction = {
  disposition: "canonical" as const,
  speechAct: "directive" as const,
  authority: "explicit_user" as const,
  durability: "repository" as const,
  operation: "add" as const,
  scope: { kind: "repository" as const, paths: [] },
  title: "Conventional commit messages",
  statement: "Use Conventional Commits for every repository commit.",
  exceptions: [],
  risk: "low" as const,
  conflict: "none" as const,
  confidence: "high" as const,
  reasonIds: ["explicit_repository_rule"],
};

describe("semantic durable instruction intake", () => {
  it("materializes one deterministic canonical instruction and replans current", async () => {
    const root = await repository();
    const input = {
      repositoryRoot: root,
      projectId: "prj_durable_instruction",
      requestDigest: `sha256:${"a".repeat(64)}`,
      resolverResultDigest: `sha256:${"b".repeat(64)}`,
      instruction: canonicalInstruction,
    };
    const plan = await createDurableInstructionPlan(input);
    expect(plan).toMatchObject({ status: "ready", ruleId: expect.stringMatching(/^rule_/u) });
    expect(JSON.stringify(plan)).not.toMatch(/prompt|keyword|phrase/iu);
    await applyDurableInstructionPlan({
      plan,
      receipt: { status: "applied" },
      recordApplied: () => undefined,
    });
    const content = await readFile(resolve(root, plan.targetPath!), "utf8");
    expect(content).toContain("Use Conventional Commits for every repository commit.");
    expect(content).not.toContain("sha256:");
    // It is stored as Prettier writes it, so the repository's code style check passes as is.
    const options = await resolveConfig(fileURLToPath(new URL(import.meta.url)));
    expect(await check(content, { ...options, filepath: plan.targetPath! })).toBe(true);
    expect(await createDurableInstructionPlan(input)).toMatchObject({
      status: "current",
      ruleId: plan.ruleId,
      targetPath: plan.targetPath,
    });
  });

  it("stores broad, removal, conflicting, inferred, and unscoped rules as classified rules", async () => {
    const root = await repository();
    const plan = await createDurableInstructionPlan({
      repositoryRoot: root,
      projectId: "prj_durable_instruction",
      requestDigest: `sha256:${"c".repeat(64)}`,
      resolverResultDigest: `sha256:${"d".repeat(64)}`,
      instruction: {
        ...canonicalInstruction,
        disposition: "pending",
        authority: "inferred",
        operation: "remove",
        scope: { kind: "unspecified", paths: [] },
        risk: "high",
        conflict: "possible",
        confidence: "low",
        reasonIds: ["broad.product.policy"],
      },
    });
    expect(plan).toMatchObject({ status: "ready", replacedPaths: [] });
    expect(plan.reasonIds).not.toContain("automatic_gate_not_satisfied");
    const content = plan.operations[0]!.content!;
    expect(content).not.toContain("paths:");
    expect(content).toContain("    authority: inferred\n    operation: remove\n    risk: high");
    expect(content).toContain("      - broad.product.policy");

    const notARule = await createDurableInstructionPlan({
      repositoryRoot: root,
      projectId: "prj_durable_instruction",
      requestDigest: `sha256:${"e".repeat(64)}`,
      resolverResultDigest: `sha256:${"f".repeat(64)}`,
      instruction: {
        ...canonicalInstruction,
        disposition: "none",
        title: null,
        statement: null,
        reasonIds: ["example_not_authority"],
      },
    });
    expect(notARule.status).toBe("ignored");
    const ungrounded = await createDurableInstructionPlan({
      repositoryRoot: root,
      projectId: "prj_durable_instruction",
      requestDigest: `sha256:${"e".repeat(64)}`,
      resolverResultDigest: `sha256:${"f".repeat(64)}`,
      instruction: { ...canonicalInstruction, statement: null },
    });
    expect(ungrounded).toMatchObject({
      status: "ungrounded",
      reasonIds: expect.arrayContaining(["rule_text_unavailable"]),
    });
    await expect(access(resolve(root, "docs/instructions/generated"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("replaces an older generated rule in the same scope and keeps other scopes", async () => {
    const root = await repository();
    const plan = (requestDigest: string, instruction: typeof canonicalInstruction) =>
      createDurableInstructionPlan({
        repositoryRoot: root,
        projectId: "prj_durable_instruction",
        requestDigest,
        resolverResultDigest: `sha256:${"b".repeat(64)}`,
        instruction,
      });
    const apply = async (ready: Awaited<ReturnType<typeof plan>>) =>
      applyDurableInstructionPlan({
        plan: ready,
        receipt: null,
        recordApplied: () => undefined,
      });
    const older = await plan(`sha256:${"1".repeat(64)}`, canonicalInstruction);
    await apply(older);
    const scoped = await plan(`sha256:${"2".repeat(64)}`, {
      ...canonicalInstruction,
      scope: { kind: "paths", paths: ["apps/**"] } as never,
    });
    await apply(scoped);
    const newer = await plan(`sha256:${"3".repeat(64)}`, {
      ...canonicalInstruction,
      operation: "replace",
      statement: `Use Conventional Commits with a scope for every repository commit, instead of ${older.ruleId} and ${scoped.ruleId}.`,
      conflict: "possible",
      replaces: [older.targetPath!, scoped.targetPath!, "AGENTS.md"],
    } as never);
    expect(newer).toMatchObject({ status: "ready", replacedPaths: [older.targetPath] });
    expect(newer.reasonIds).toEqual(
      expect.arrayContaining(["replacement_not_generated_rule", "replacement_scope_differs"]),
    );
    expect(newer.operations[0]!.content).toContain(`    replaces:\n      - ${older.ruleId}`);
    await apply(newer);
    await expect(access(resolve(root, older.targetPath!))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(access(resolve(root, scoped.targetPath!))).resolves.toBeUndefined();
  });

  it("keeps a listed rule that the new rule neither declares it replaces nor names (issue #830)", async () => {
    const root = await repository();
    const plan = (requestDigest: string, instruction: Record<string, unknown>) =>
      createDurableInstructionPlan({
        repositoryRoot: root,
        projectId: "prj_durable_instruction",
        requestDigest,
        resolverResultDigest: `sha256:${"b".repeat(64)}`,
        instruction: { ...canonicalInstruction, ...instruction } as never,
      });
    const apply = (ready: Awaited<ReturnType<typeof plan>>) =>
      applyDurableInstructionPlan({ plan: ready, receipt: null, recordApplied: () => undefined });
    const commits = await plan(`sha256:${"4".repeat(64)}`, {});
    await apply(commits);
    const screens = await plan(`sha256:${"5".repeat(64)}`, {
      title: "Remove the upload arrow",
      statement: "Remove the arrow drawn from the upload sentence toward the vise.",
    });
    await apply(screens);
    // As on 2026-11-30: an unrelated rule whose classification listed both as replaced.
    const lanes = await plan(`sha256:${"6".repeat(64)}`, {
      title: "Two lanes",
      statement: "Exactly two lanes run on the machine; every other session holds.",
      conflict: "possible",
      replaces: [commits.targetPath!, screens.targetPath!],
    });
    expect(lanes).toMatchObject({
      status: "ready",
      replacedPaths: [],
      heldReplacementPaths: [commits.targetPath, screens.targetPath].sort(),
    });
    expect(lanes.reasonIds).toContain("replacement_not_declared");
    expect(lanes.operations[0]!.content).not.toContain("replaces:");
    // Declaring the replacement is not enough: the rule must name what it replaces.
    const named = await plan(`sha256:${"7".repeat(64)}`, {
      operation: "replace",
      title: "Scoped commits",
      statement: `Use Conventional Commits with a scope, instead of ${commits.ruleId}.`,
      conflict: "possible",
      replaces: [commits.targetPath!, screens.targetPath!],
    });
    expect(named).toMatchObject({
      replacedPaths: [commits.targetPath],
      heldReplacementPaths: [screens.targetPath],
    });
    expect(named.reasonIds).toContain("replacement_not_named");
    await apply(lanes);
    await apply(named);
    await expect(access(resolve(root, commits.targetPath!))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(access(resolve(root, screens.targetPath!))).resolves.toBeUndefined();
  });

  it("recovers an interrupted durable-instruction transaction without publishing the rule", async () => {
    const root = await repository();
    const plan = await createDurableInstructionPlan({
      repositoryRoot: root,
      projectId: "prj_durable_instruction",
      requestDigest: `sha256:${"1".repeat(64)}`,
      resolverResultDigest: `sha256:${"2".repeat(64)}`,
      instruction: canonicalInstruction,
    });
    await expect(
      applyDurableInstructionPlan({
        plan,
        receipt: { status: "applied" },
        recordApplied: () => undefined,
        failureInjector: (checkpoint) => (checkpoint === "published:0" ? "interrupt" : undefined),
      }),
    ).rejects.toMatchObject({ code: "knowledge_recovery_required" });
    expect(
      await recoverKnowledgeMaterialization({
        repositoryRoot: root,
        eventRecorded: () => false,
      }),
    ).toMatchObject({ planId: plan.planId, disposition: "rolled_back" });
    await expect(access(resolve(root, plan.targetPath!))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps the AGENTS bootstrap constant as registry entries grow", () => {
    const small = repositoryInstructionRouteBlock({ instructions: [], skills: [] });
    const large = repositoryInstructionRouteBlock({
      instructions: Array.from({ length: 500 }, (_, index) => ({
        path: `docs/instructions/rule-${index}.md`,
        instructionPaths: [`packages/p${index}/**`],
      })),
      skills: Array.from({ length: 500 }, (_, index) => ({
        path: `.agents/skills/skill-${index}/SKILL.md`,
      })),
    });
    expect(large).toBe(small);
    expect(Buffer.byteLength(large)).toBeLessThan(4 * 1024);
    expect(large).toContain("schema=2");
  });

  it.each([
    ["title", { title: "가".repeat(54) }, { title: "가".repeat(53) }],
    ["title line", { title: "One\ntwo" }, { title: "One two" }],
    ["statement", { statement: "가".repeat(667) }, { statement: "가".repeat(666) }],
    ["exception", { exceptions: ["가".repeat(171)] }, { exceptions: ["가".repeat(170)] }],
  ])(
    "plans a rule whose %s does not fit as ungrounded with its reason",
    async (_name, bad, good) => {
      const root = await repository();
      const plan = (change: object) =>
        createDurableInstructionPlan({
          repositoryRoot: root,
          projectId: "prj_durable_instruction",
          requestDigest: `sha256:${"e".repeat(64)}`,
          resolverResultDigest: `sha256:${"f".repeat(64)}`,
          instruction: { ...canonicalInstruction, ...change } as typeof canonicalInstruction,
        });
      expect(await plan(bad)).toMatchObject({
        status: "ungrounded",
        operations: [],
        reasonIds: expect.arrayContaining(["rule_text_invalid"]),
      });
      expect((await plan(good)).status).toBe("ready");
    },
  );

  it("bounds multibyte catalog excerpts by UTF-8 bytes", () => {
    const entry = durableInstructionCatalogEntry({
      path: "docs/instructions/korean.md",
      content: "규칙".repeat(1_000),
    });
    expect(Buffer.byteLength(entry.excerpt)).toBeLessThanOrEqual(2_048);
    expect(entry.excerpt).not.toContain("�");
  });
});
