import type { KnowledgeConvergenceInput } from "@lervo/repository-knowledge";
import { expect, it } from "vitest";

import type { ParkedConvergenceSource } from "../src/convergence-parking.js";
import { pacedDocuments } from "../src/normalization-pacing.js";

const parked = [{ stage: "normalization", path: "docs/parked.md" }] as ParkedConvergenceSource[];
const judge = (
  normalizationPaced: boolean,
  pendingNormalization: string[],
  currencyReasons: string[],
  sources: ParkedConvergenceSource[] = [],
) =>
  pacedDocuments({
    state: { stageData: { normalizationPaced } } as unknown as KnowledgeConvergenceInput,
    parked: sources,
    pendingNormalization,
    currencyReasons,
  });

it("takes a pending document for a paced one only when the backlog held it", () => {
  const pending = ["docs/a.md", "docs/parked.md"];
  const reasons = ["normalization_pending"];
  expect(judge(true, pending, reasons, parked)).toEqual({
    paced: ["docs/a.md"],
    nothingElseLeft: true,
  });
  // Without a full backlog a document left over is unfinished work, not a wait.
  expect(judge(false, pending, reasons, parked)).toEqual({ paced: [], nothingElseLeft: false });
  expect(judge(false, ["docs/parked.md"], reasons, parked).nothingElseLeft).toBe(true);
});

it("never lets a paced document hide another reason, or a repository with nothing left wait", () => {
  expect(judge(true, ["docs/a.md"], ["normalization_pending", "lint_invalid"])).toEqual({
    paced: ["docs/a.md"],
    nothingElseLeft: false,
  });
  expect(judge(true, [], [])).toEqual({ paced: [], nothingElseLeft: false });
});
