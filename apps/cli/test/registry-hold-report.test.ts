import type { RepositoryLayoutMigrationPlan } from "@lervo/repository-knowledge";
import { describe, expect, it, vi } from "vitest";

// pli_0fb2e0eb: a concept the registry cannot read safely is named in every report, never passed.
const heldRegistryItems: NonNullable<RepositoryLayoutMigrationPlan["heldRegistryItems"]> = [
  {
    registry: "concepts",
    path: ".lervo/state/knowledge/current/structural/concepts/af/concept_af1498caa261a7030abb2e56.yaml",
    reason: "over the 1 MiB concept bound",
    holds: "concept",
    documentPath: "docs/knowledge/index.md",
  },
  {
    registry: "candidates",
    path: ".lervo/state/knowledge/candidates/kcomp_aaaaaaaaaaaaaaaaaaaaaaaa.json",
    reason: "a symbolic link",
    holds: "machine_move",
  },
];

const migration = vi.hoisted(() => ({ output: null as unknown }));
vi.mock("../src/knowledge-command.js", () => ({
  runKnowledgeCommand: vi.fn(),
  runKnowledgeMigration: async (input: {
    io: { stdout(message: string): void };
    observeLayout?: (layout: unknown) => void;
  }) => {
    input.observeLayout?.({ deferredDocuments: [], heldRegistryItems });
    input.io.stdout(`${JSON.stringify(migration.output)}\n`);
    return 1;
  },
}));

const { inspectKnowledge } = await import("../src/upgrade-stage-inspection.js");
const { heldRegistryItemAdvisories, heldRegistryItemLines } =
  await import("../src/registry-hold-lines.js");
const { documentRouteDeferralInstruction } =
  await import("../src/document-route-deferral-attention.js");

describe("held registry files in upgrade, migration, and attention reports", () => {
  it("carries each held file and its reason into the upgrade knowledge stage", async () => {
    migration.output = {
      schemaVersion: 1,
      status: "failed",
      error: { code: "knowledge_plan_stale", message: "stale" },
    };
    expect(await inspectKnowledge("/repository")).toMatchObject({
      heldRegistryItems,
      heldRegistryItemCount: 2,
    });
  });

  it("prints one line per held file with what waits on it", () => {
    expect(heldRegistryItemLines(heldRegistryItems, "  ")).toEqual([
      "  Registry files held: 2",
      "    .lervo/state/knowledge/current/structural/concepts/af/concept_af1498caa261a7030abb2e56.yaml: over the 1 MiB concept bound (its document's moves wait; its part of the registry digest is its reason)",
      "    .lervo/state/knowledge/candidates/kcomp_aaaaaaaaaaaaaaaaaaaaaaaa.json: a symbolic link (its move to the sharded path waits)",
    ]);
    expect(heldRegistryItemLines([], "")).toEqual([]);
  });

  it("raises one non-gating attention advisory per held file, naming it and why", () => {
    const [concept] = heldRegistryItemAdvisories(heldRegistryItems);
    expect(concept).toMatchObject({
      code: "knowledge_registry_item_held",
      detail:
        ".lervo/state/knowledge/current/structural/concepts/af/concept_af1498caa261a7030abb2e56.yaml: over the 1 MiB concept bound",
    });
    expect(concept!.command).toContain("the concept of docs/knowledge/index.md");
    expect(concept!.command).toContain("the rest of the knowledge refresh goes on");
  });

  it("explains a document move that waits on its unreadable concept", () => {
    expect(
      documentRouteDeferralInstruction({
        path: "EXAMPLE_VISION.md",
        reason: "registry_unreadable",
        resolution: "registry_unreadable",
        subject: "document",
      }),
    ).toContain("its move waits on that one file");
  });
});

// ADR-0713 follow-up: a concept the compile would write past 1 MiB is held alone and named.
describe("a structural concept held past the bound", () => {
  it("is named with its document, and its advisory says the rest compiles", async () => {
    const { heldStructuralConceptItems } = await import("../src/registry-hold-lines.js");
    const items = heldStructuralConceptItems({
      heldConcepts: [
        {
          path: ".lervo/state/knowledge/current/structural/concepts/af/concept_af1498caa261a7030abb2e56.yaml",
          conceptId: "concept_af1498caa261a7030abb2e56",
          documentPath: "docs/knowledge/index.md",
          bytes: 1_200_000,
          reason: "over the 1 MiB concept bound",
        },
      ],
    });
    expect(heldRegistryItemLines(items, "")[1]).toBe(
      "  .lervo/state/knowledge/current/structural/concepts/af/concept_af1498caa261a7030abb2e56.yaml: over the 1 MiB concept bound (its new version is not written; the file keeps the bytes Lervo last generated, and every other output compiles)",
    );
    const [advisory] = heldRegistryItemAdvisories(items);
    expect(advisory!.command).toContain(
      "of docs/knowledge/index.md would be past the 1 MiB concept bound",
    );
    expect(advisory!.command).toContain("every other output compiles");
    expect(heldStructuralConceptItems({})).toEqual([]);
  });
});
