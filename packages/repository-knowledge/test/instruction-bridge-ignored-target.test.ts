import { execFileSync } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyKnowledgeInstructionBridgePlan,
  applyKnowledgeMigrationPlan,
  createKnowledgeInstructionBridgePlan,
  createKnowledgeMigrationPlan,
  inspectRepositoryKnowledgeCurrency,
  lintRepositoryKnowledge,
} from "../src/index.js";
import { planInstructionBridgeRecordOperations } from "../src/repository-layout-instruction-surfaces.js";

const roots: string[] = [];
const at = (minute: number) => new Date(Date.UTC(2026, 11, 24, 0, minute));

function git(root: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@lervo.invalid", ...args], {
    cwd: root,
    stdio: "ignore",
  });
}

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-bridge-ignored-"));
  roots.push(root);
  git(root, "init", "-b", "main");
  await writeFile(resolve(root, "AGENTS.md"), "# Agent instructions\n\nCanonical policy.\n");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_bridge_ignored", now: at(0) }));
  await migrate(root);
  return root;
}

async function migrate(root: string): Promise<void> {
  const plan = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" });
  if (plan.operations.some((operation) => operation.action !== "unchanged"))
    await applyKnowledgeMigrationPlan(plan, at(1), () => undefined);
}

const bridge = (root: string) =>
  createKnowledgeInstructionBridgePlan({ repositoryRoot: root, provider: "claude" });

async function apply(plan: Awaited<ReturnType<typeof bridge>>) {
  return applyKnowledgeInstructionBridgePlan({
    plan,
    ...(plan.status === "review_required"
      ? { approvedOperationId: plan.operationId, approvedHash: plan.approvalHash }
      : {}),
    now: at(2),
    recordApplied: () => undefined,
  });
}

async function ignoreClaude(root: string): Promise<void> {
  const path = resolve(root, ".gitignore");
  const present = await readFile(path, "utf8").catch(() => "");
  await writeFile(path, `${present}\nCLAUDE.md\n`);
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

// ADR-0922: a bridge is a tracked record of a tracked target; an ignored CLAUDE.md has no bridge.
describe("instruction bridge whose target Git ignores", () => {
  it("plans nothing for an ignored CLAUDE.md that is not there yet", async () => {
    const root = await repository();
    await ignoreClaude(root);

    const plan = await bridge(root);

    expect(plan).toMatchObject({
      status: "current",
      operations: [],
      target: { path: "CLAUDE.md", action: "unchanged", classification: "git_ignored" },
    });
    expect((await inspectRepositoryKnowledgeCurrency(root)).reasons).not.toContain(
      "instruction_bridge_pending",
    );
  });

  it("plans nothing for a person's own ignored CLAUDE.md", async () => {
    const root = await repository();
    await ignoreClaude(root);
    await writeFile(resolve(root, "CLAUDE.md"), "my own notes\n");

    expect(await bridge(root)).toMatchObject({ status: "current", operations: [] });
  });

  it("takes back a record committed for an ignored CLAUDE.md and leaves the file alone", async () => {
    const root = await repository();
    await apply(await bridge(root));
    const written = await readFile(resolve(root, "CLAUDE.md"), "utf8");
    await ignoreClaude(root);

    const plan = await bridge(root);
    expect(plan).toMatchObject({ status: "ready", target: { classification: "git_ignored" } });
    expect(plan.operations.find((item) => item.path === plan.bridgeRecordPath)).toMatchObject({
      action: "delete",
    });
    expect(plan.operations.some((item) => item.path === "CLAUDE.md")).toBe(false);
    expect((await apply(plan)).targetAfterHash).toBeNull();

    expect(await exists(resolve(root, plan.bridgeRecordPath))).toBe(false);
    expect(await readFile(resolve(root, "CLAUDE.md"), "utf8")).toBe(written);
    expect((await lintRepositoryKnowledge(root)).valid).toBe(true);
    expect(await readFile(resolve(root, "docs/knowledge/instructions.md"), "utf8")).not.toContain(
      "CLAUDE.md",
    );
    expect(await bridge(root)).toMatchObject({ status: "current", operations: [] });
    const next = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" });
    expect(next.operations.filter((item) => item.action !== "unchanged")).toEqual([]);
  });

  it("takes back the record in a clone that never had the ignored file", async () => {
    const root = await repository();
    await apply(await bridge(root));
    await ignoreClaude(root);
    await rm(resolve(root, "CLAUDE.md"));

    await apply(await bridge(root));

    expect(await exists(resolve(root, "CLAUDE.md"))).toBe(false);
    expect((await lintRepositoryKnowledge(root)).valid).toBe(true);
  });

  it("removes the record instead of rebinding it when a layout migration rewrites AGENTS.md", async () => {
    const root = await repository();
    const { bridgeRecordPath } = await bridge(root);
    const rewrite = () =>
      planInstructionBridgeRecordOperations({
        root,
        preparedScan: undefined,
        documentFacts: undefined,
        referenceChanges: new Map(),
        managedAgentRouteOperation: {
          path: "AGENTS.md",
          action: "update",
          ownership: "managed_blocks",
          mediaType: "text/markdown",
          content: "# Agent instructions\n\nRewritten.\n",
          desiredHash: "unused",
        },
      });
    await apply(await bridge(root));
    expect(await rewrite()).toMatchObject([{ path: bridgeRecordPath, action: "update" }]);

    await ignoreClaude(root);
    expect(await rewrite()).toMatchObject([{ path: bridgeRecordPath, action: "delete" }]);
  });

  it("keeps the bridge of a tracked CLAUDE.md that an ignore pattern also matches", async () => {
    const root = await repository();
    await apply(await bridge(root));
    git(root, "add", "-A");
    git(root, "commit", "-m", "track the entrypoint");
    await ignoreClaude(root);

    const kept = await bridge(root);
    expect(kept.target.classification).toBe("managed_bridge");
    expect(kept.operations.find((item) => item.path === kept.bridgeRecordPath)).toMatchObject({
      action: "unchanged",
    });

    await rm(resolve(root, "CLAUDE.md"));
    expect(await bridge(root)).toMatchObject({
      status: "review_required",
      target: { action: "create", classification: "missing" },
    });
  });
});
