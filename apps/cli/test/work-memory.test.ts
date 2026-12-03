import { EMPTY_WORK_LEDGER, type WorkLedger, type WorkRecord } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { workDoneMemory } from "../src/work-memory.js";

const juno = {
  kind: "agent" as const,
  agentId: `agt_${"1".repeat(24)}`,
  workspaceId: `wsp_${"3".repeat(24)}`,
};
const bora = {
  kind: "agent" as const,
  agentId: `agt_${"2".repeat(24)}`,
  workspaceId: `wsp_${"3".repeat(24)}`,
};
const work = `pli_${"a".repeat(24)}`;
const review = `pli_${"b".repeat(24)}`;
const commit = "c".repeat(40);

function ledger(records: Partial<WorkRecord>[]): WorkLedger {
  return {
    ...EMPTY_WORK_LEDGER,
    records: new Map(records.map((record) => [record.itemId!, record as WorkRecord])),
  };
}
const worked = (result: WorkRecord["result"]): Partial<WorkRecord> => ({
  itemId: work,
  title: "Ship schema 21",
  doneWhen: "Readers accept it",
  worker: juno,
  reviews: null,
  result,
});
const reviewed = (verdict: "approve" | "problem", reviewCommit: string | null) =>
  ledger([
    worked({ commit, branch: null, verdict: null, messageDigest: null }),
    {
      itemId: review,
      title: "Review it",
      doneWhen: "A verdict",
      worker: bora,
      reviews: work,
      result: { commit: reviewCommit, branch: null, verdict, messageDigest: null },
    },
  ]);

describe("the memory lervo work done makes (ADR-0701)", () => {
  it("makes the worker's result only from a result with a commit and no verdict", () => {
    expect(
      workDoneMemory(
        ledger([worked({ commit, branch: null, verdict: null, messageDigest: null })]),
        work,
      ),
    ).toEqual({
      kind: "work_done",
      worker: { agentId: juno.agentId, workspaceId: juno.workspaceId },
      item: { itemId: work, title: "Ship schema 21", doneWhen: "Readers accept it" },
      commit,
    });
    expect(
      workDoneMemory(
        ledger([worked({ commit: null, branch: null, verdict: null, messageDigest: null })]),
        work,
      ),
    ).toBeNull();
  });

  it("gives a problem verdict to the reviewed work's worker, and makes nothing of an approval", () => {
    expect(workDoneMemory(reviewed("problem", null), review)).toEqual({
      kind: "review_problem",
      worker: { agentId: juno.agentId, workspaceId: juno.workspaceId },
      reviewerAgentId: bora.agentId,
      item: { itemId: work, title: "Ship schema 21" },
      commit,
    });
    expect(workDoneMemory(reviewed("approve", commit), review)).toBeNull();
  });
});
