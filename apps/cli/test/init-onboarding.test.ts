import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import { bootstrapOnboarding } from "../src/init-onboarding.js";
import { onboardingText } from "../src/init-onboarding-text.js";
import type { CliIo } from "../src/types.js";

const failure = {
  schemaVersion: 1,
  status: "failed",
  error: { code: "EACCES", message: "permission denied" },
};

vi.mock("../src/knowledge-migration-command.js", () => ({
  runKnowledgeMigration: ({ io }: { io: CliIo }) => {
    io.stdout(JSON.stringify(failure));
    return Promise.resolve(1);
  },
}));

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("the knowledge stages lervo init runs", () => {
  it("say the code of a stage that failed before it had a plan", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-init-onboarding-"));
    roots.push(root);
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_init_onboarding" }));
    const result = await bootstrapOnboarding(root);
    expect(result).toEqual({
      status: "lervo_debt",
      completedStages: ["project_identity", "capability_repository_migration"],
      pendingStage: "knowledge",
      pendingPlan: failure,
      debtReason: "EACCES",
    });
    expect(onboardingText(result, root)).toBe(
      [
        "Onboarding: lervo_debt",
        "completed: project_identity, capability_repository_migration",
        "pending: knowledge (Lervo debt: EACCES; lervo upgrade --apply retries it, no owner action)",
        "",
      ].join("\n"),
    );
  });
});
