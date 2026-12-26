// ADR-0992: what the successor of an obligation takes over from its finished batch.
import { expect, it } from "vitest";
import {
  sha256,
  type KnowledgeConvergenceBaseline,
  type KnowledgeConvergenceInput,
} from "@lervo/repository-knowledge";

import { carriedNormalization } from "../src/normalization-batch-carry.js";

const before = { "docs/a.md": "a", "docs/b.md": "b", "docs/c.md": "c" };
const documents = (...paths: (keyof typeof before)[]) =>
  paths.map((path) => ({ path, contentHash: sha256(before[path]) }));

function baseline(
  sources: Record<string, string>,
  changes: Partial<KnowledgeConvergenceBaseline> = {},
): KnowledgeConvergenceBaseline {
  return {
    policyHash: sha256("policy"),
    delegationHash: sha256("delegation"),
    sources: Object.entries(sources).map(([path, bytes]) => ({ path, contentHash: sha256(bytes) })),
    ...changes,
  } as KnowledgeConvergenceBaseline;
}

function predecessor(
  stageData: Record<string, unknown>,
  stages: readonly string[] = ["assessment", "normalization_generation"],
): KnowledgeConvergenceInput {
  return {
    baseline: baseline(before),
    stageData,
    receipts: stages.map((stage) => ({ stage })),
  } as unknown as KnowledgeConvergenceInput;
}

const batch = (paths: string[], extra = {}) => ({ normalizationBatch: { paths, ...extra } });

it("hands over the unchanged documents of a batch that was finished and not reviewed", () => {
  const finished = predecessor(batch(["docs/a.md", "docs/b.md"]));
  expect(carriedNormalization(finished, baseline({ ...before, "docs/c.md": "changed" }))).toEqual({
    documents: documents("docs/a.md", "docs/b.md"),
    turns: 0,
  });
  expect(carriedNormalization(finished, baseline({ ...before, "docs/a.md": "changed" }))).toEqual({
    documents: documents("docs/b.md"),
    turns: 0,
  });
  expect(carriedNormalization(finished, baseline({ "docs/c.md": "c" }))).toBeNull();
});

it("hands over nothing under another policy or delegation, or without a batch", () => {
  const finished = predecessor(batch(["docs/a.md"]));
  for (const key of ["policyHash", "delegationHash"])
    expect(
      carriedNormalization(finished, baseline(before, { [key]: sha256("another") })),
      key,
    ).toBeNull();
  expect(carriedNormalization(predecessor({}), baseline(before))).toBeNull();
  expect(
    carriedNormalization(predecessor({ normalizationBatch: null }), baseline(before)),
  ).toBeNull();
});

it("leaves out what the review of the batch rejected", () => {
  const reviewed = (...decisions: ("accept" | "reject")[]) =>
    predecessor({
      ...batch(["docs/a.md", "docs/b.md"]),
      normalizationReview: {
        decisions: documents("docs/a.md", "docs/b.md").map(({ contentHash }, index) => ({
          sourceContentHash: contentHash,
          decision: decisions[index],
        })),
      },
    });
  expect(carriedNormalization(reviewed("reject", "accept"), baseline(before))).toEqual({
    documents: documents("docs/b.md"),
    turns: 0,
  });
  expect(carriedNormalization(reviewed("reject", "reject"), baseline(before))).toBeNull();
});

it("passes on a batch the obligation was handed and never reached, but not one that had its turn", () => {
  const carried = { carriedNormalization: { documents: documents("docs/a.md"), turns: 2 } };
  expect(carriedNormalization(predecessor(carried, ["assessment"]), baseline(before))).toEqual(
    carried.carriedNormalization,
  );
  expect(carriedNormalization(predecessor(carried), baseline(before))).toBeNull();
  // The batch this obligation finished itself is what counts, not the one it was handed.
  expect(
    carriedNormalization(predecessor({ ...carried, ...batch(["docs/b.md"]) }), baseline(before)),
  ).toEqual({ documents: documents("docs/b.md"), turns: 0 });
});

it("stops handing a batch over after three obligations took it over without a review", () => {
  const taken = (carriedTurns: number) =>
    carriedNormalization(predecessor(batch(["docs/a.md"], { carriedTurns })), baseline(before));
  expect(taken(2)).toEqual({ documents: documents("docs/a.md"), turns: 2 });
  expect(taken(3)).toBeNull();
});
