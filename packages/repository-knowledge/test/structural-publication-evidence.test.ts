import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  createKnowledgeMigrationPlanForScan,
  RepositoryKnowledgeQueryIndex,
  scanRepositoryKnowledge,
  type KnowledgeMigrationPlan,
  type RepositorySupplementalSource,
} from "../src/index.js";
import { defaultRepositoryKnowledgePolicy } from "../src/policy.js";

const roots: string[] = [];
const projectId = "prj_publicationfixture";
async function fixture() {
  const root = await mkdtemp(resolve(tmpdir(), "structural-publication-evidence-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId }));
  await writeFile(resolve(root, "README.md"), "# Stable repository\n\nPortable source.\n");
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function publications(plan: KnowledgeMigrationPlan) {
  return plan.operations
    .filter((operation) => operation.mediaType === "text/markdown")
    .map(({ path, desiredHash, content }) => ({ path, desiredHash, content }));
}

function evidence(
  kind: "execution_event" | "verification_result",
  id: string,
): RepositorySupplementalSource {
  const event = kind === "execution_event";
  return {
    path: `@${event ? "event" : "verification"}/${id}`,
    kind,
    classification: "ordinary",
    content: JSON.stringify({ fixture: id }) + "\n",
    origin: event ? "execution_event_store" : "verification_event_cas",
    unitKind: event ? "event" : "verification",
    locator: `${event ? "event" : "verification"}:${id}`,
    title: "Local fixture evidence",
    adapter: "fixture-evidence-v1",
  };
}

describe("structural publication evidence boundary", () => {
  it("preserves publication bytes across unequal host histories while retaining full evidence units", async () => {
    const root = await fixture();
    const scans = [];
    const plans = [];
    for (const count of [0, 1, 7]) {
      const supplementalSources = Array.from({ length: count }, (_, index) =>
        evidence(index % 2 === 0 ? "execution_event" : "verification_result", `fixture${index}`),
      );
      const scan = await scanRepositoryKnowledge({
        repositoryRoot: root,
        projectId,
        policy: defaultRepositoryKnowledgePolicy,
        supplementalSources,
        observeRevision: async () => ({ status: "observed", content: `${"a".repeat(40)}\n` }),
      });
      expect(
        scan.units.filter((unit) => unit.unitKind === "event" || unit.unitKind === "verification"),
      ).toHaveLength(count);
      scans.push(scan);
      plans.push(
        await createKnowledgeMigrationPlanForScan({
          repositoryRoot: root,
          scan,
          documentFacts: undefined,
        }),
      );
    }
    expect(new Set(scans.map((scan) => scan.snapshotId)).size).toBe(3);
    expect(publications(plans[1]!)).toEqual(publications(plans[0]!));
    expect(publications(plans[2]!)).toEqual(publications(plans[0]!));
    const index = publications(plans[2]!).find(
      (item) => item.path === "docs/knowledge/index.md",
    )!.content;
    expect(index).not.toMatch(/- (execution_event|verification_result|revision_metadata):/u);
  });

  it("ignores revision availability in publication counts but still binds ordinary source changes", async () => {
    const root = await fixture();
    const plans = [];
    for (const observed of [false, true]) {
      const scan = await scanRepositoryKnowledge({
        repositoryRoot: root,
        projectId,
        policy: defaultRepositoryKnowledgePolicy,
        observeRevision: async () =>
          observed
            ? { status: "observed", content: `${"b".repeat(40)}\n` }
            : { status: "unavailable", reason: "git_head_unavailable" },
      });
      plans.push(
        await createKnowledgeMigrationPlanForScan({
          repositoryRoot: root,
          scan,
          documentFacts: undefined,
        }),
      );
    }
    expect(publications(plans[1]!)).toEqual(publications(plans[0]!));
    await writeFile(resolve(root, "README.md"), "# Changed source\n\nDifferent canonical bytes.\n");
    const scan = await scanRepositoryKnowledge({
      repositoryRoot: root,
      projectId,
      policy: defaultRepositoryKnowledgePolicy,
    });
    const changed = await createKnowledgeMigrationPlanForScan({
      repositoryRoot: root,
      scan,
      documentFacts: undefined,
    });
    expect(publications(changed)).not.toEqual(publications(plans[0]!));
  });

  it.each([
    ["within the limits", {}],
    ["over the file count", { maxFiles: 24 }],
    ["over the retained text", { maxTotalBytes: 16_384 }],
  ])("plans the same bytes with and without host evidence %s", async (_name, limits) => {
    const root = await fixture();
    const supplementalSources = Array.from({ length: 30 }, (_, index) =>
      evidence(index % 2 === 0 ? "execution_event" : "verification_result", `fixture${index}`),
    ).map((source) => ({ ...source, content: `${JSON.stringify({ text: "e".repeat(800) })}\n` }));
    const policy = {
      ...defaultRepositoryKnowledgePolicy,
      limits: { ...defaultRepositoryKnowledgePolicy.limits, ...limits },
    };
    const scan = (sources: RepositorySupplementalSource[]) =>
      scanRepositoryKnowledge({
        repositoryRoot: root,
        projectId,
        policy,
        supplementalSources: sources,
      });
    const bare = await scan([]);
    const windowed = await scan(supplementalSources);
    expect(windowed.snapshotId).not.toBe(bare.snapshotId);
    expect(windowed.skippedForBudget.count > bare.skippedForBudget.count).toBe(
      Object.keys(limits).length > 0,
    );

    const plan = await createKnowledgeMigrationPlanForScan({
      repositoryRoot: root,
      scan: bare,
      documentFacts: undefined,
    });

    expect(
      await createKnowledgeMigrationPlanForScan({
        repositoryRoot: root,
        scan: windowed,
        documentFacts: undefined,
      }),
    ).toEqual(plan);
  });

  it("leaves nothing to rewrite between a plan with host evidence and one without, and finds the same", async () => {
    const root = await fixture();
    const supplementalSources = [
      evidence("execution_event", "fixture"),
      evidence("verification_result", "fixture"),
    ];
    const answers = async () => {
      const index = await RepositoryKnowledgeQueryIndex.prepare({
        repositoryRoot: root,
        preparationCache: "disabled",
        supplementalSources,
      });
      return ["portable source", "stable repository", "fixture evidence"].map(
        (query) => index.query({ query }).hits,
      );
    };
    const changes = (plan: KnowledgeMigrationPlan) =>
      plan.operations.filter((operation) => operation.action !== "unchanged");
    const at = new Date("2026-12-24T00:00:00Z");
    await applyKnowledgeMigrationPlan(
      await createKnowledgeMigrationPlan({ repositoryRoot: root, supplementalSources }),
      at,
      () => undefined,
      { supplementalSources },
    );
    const afterCommand = await answers();
    expect(afterCommand[0]).not.toHaveLength(0);

    const background = await createKnowledgeMigrationPlan({ repositoryRoot: root });

    expect(changes(background)).toEqual([]);
    await applyKnowledgeMigrationPlan(background, at, () => undefined);
    expect(await answers()).toEqual(afterCommand);
    expect(
      changes(await createKnowledgeMigrationPlan({ repositoryRoot: root, supplementalSources })),
    ).toEqual([]);
  });
});
