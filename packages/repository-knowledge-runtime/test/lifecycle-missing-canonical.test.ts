import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { canonicalJson, sha256 } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { discoverConvergenceBaseline } from "../src/baseline.js";
import { seedDelegationFromTemplate } from "../src/delegation-seeding.js";
import { verifyConvergenceLifecycle } from "../src/lifecycle-final.js";
import { nextLifecyclePlan } from "../src/lifecycle-next-plan.js";
import { fixture } from "./fixture.js";
import { obligationInput, seamContext, workforceSeam } from "./stage-seam-fixture.js";

vi.mock(
  "../src/workforce.js",
  async () => (await import("./stage-seam-fixture.js")).workforceSeam.module,
);

const execute = promisify(execFile);
const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  workforceSeam.reset();
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function fixtureWithout(...paths: string[]) {
  const f = await fixture(true);
  fixtures.push(f);
  workforceSeam.delegation = f.delegation;
  for (const path of paths) await rm(resolve(f.root, path));
  await execute("git", [
    "-C",
    f.root,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@lervo.invalid",
    "commit",
    "-am",
    `remove ${paths.join(", ")}`,
  ]);
  return f;
}

async function lifecycleState(f: Awaited<ReturnType<typeof fixture>>) {
  const baseline = await discoverConvergenceBaseline(f.root, f.events, f.artifacts);
  return obligationInput("kconv_missing_canonical", baseline);
}

// ADR-0872: a repository without AGENTS.md gets it from migration before any bridge is planned.
it("lets lifecycle migration create a missing AGENTS.md instead of refusing the bridge", async () => {
  const f = await fixtureWithout("AGENTS.md");

  const baseline = await discoverConvergenceBaseline(f.root, f.events, f.artifacts);
  const state = obligationInput("kconv_missing_canonical", baseline);
  const result = await verifyConvergenceLifecycle(seamContext(f.storage), state, () => undefined);

  expect(result).toMatchObject({ failureCode: null, nextStage: "lifecycle_verification" });
  expect(await readFile(resolve(f.root, "AGENTS.md"), "utf8")).toContain(
    "<!-- lervo:generated repository-agent-entrypoint-v1 -->",
  );
});

// ADR-0872: a template seed keeps the root migration creates, or the migration that writes
// AGENTS.md lands outside the delegation and fails with knowledge_authority_unavailable.
it("seeds a template root that migration creates, and drops one that stays absent", async () => {
  const f = await fixtureWithout("AGENTS.md");
  const delegation = f.delegation!;
  const roots = ["docs/specs", "AGENTS.md", "docs/absent"];
  const seeded = await seedDelegationFromTemplate({
    storage: f.storage,
    now: new Date(),
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    template: {
      parentRoleId: "developer",
      roleIds: {
        generator: "developer",
        reviewer: "developer",
        writer: "developer",
        integrator: "developer",
      },
      canonicalRoots: roots,
      normalizationRoots: roots,
      providers: ["claude"],
      integrationRef: delegation.integrationTarget.ref,
      resourceCeilings: delegation.resourceCeilings,
      verificationSuite: "repository_default",
    },
  });
  expect(seeded.canonicalRoots).toEqual(["docs/specs", "AGENTS.md"]);
  expect(seeded.normalizationRoots).toEqual(["docs/specs", "AGENTS.md"]);

  workforceSeam.delegation = {
    ...delegation,
    canonicalRoots: seeded.canonicalRoots,
    normalizationRoots: seeded.normalizationRoots,
  };
  const result = await verifyConvergenceLifecycle(
    seamContext(f.storage),
    await lifecycleState(f),
    () => undefined,
  );
  expect(result).toMatchObject({ failureCode: null, nextStage: "lifecycle_verification" });
  expect(await readFile(resolve(f.root, "AGENTS.md"), "utf8")).toContain(
    "<!-- lervo:generated repository-agent-entrypoint-v1 -->",
  );
});

// With AGENTS.md present, a pending bridge goes before a migration with changes (ADR-0185), and a
// parked exact bridge plan yields to that migration (ADR-0485).
it("plans a pending bridge before migration, and migration once that bridge is parked", async () => {
  const f = await fixtureWithout("README.md");
  const state = await lifecycleState(f);
  // Only a bridge plan names a target; the migration creates the removed README.md.
  const migrates = (plan: object | null) =>
    plan !== null &&
    !("target" in plan) &&
    (plan as { operations: { path: string; action: string }[] }).operations.some(
      (operation) => operation.path === "README.md" && operation.action === "create",
    );

  const bridge = await nextLifecyclePlan(seamContext(f.storage), state);
  expect(bridge).toMatchObject({
    status: "review_required",
    target: { path: "CLAUDE.md", action: "create" },
  });

  state.stageData = {
    ...state.stageData,
    parkedSources: [
      {
        stage: "lifecycle",
        path: "instruction_bridge",
        contentHash: sha256(canonicalJson(bridge)),
        reason: "review_rejected",
        attempts: 1,
        reasons: ["kept out by the reviewer"],
      },
    ],
  };
  expect(migrates(await nextLifecyclePlan(seamContext(f.storage), state))).toBe(true);
});
