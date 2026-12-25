// The plan text of `lervo knowledge store plan` says where the items come from (ADR-0935).
import {
  knowledgeStoreMigrationPlan,
  type KnowledgeStoreMigrationSource,
} from "@lervo/repository-knowledge";
import { expect, it } from "vitest";

import { formatKnowledgeStoreMigrationPlan } from "../src/knowledge-store-migration-format.js";

const line = "Records Lervo wrote here that no commit holds";

function planText(...sources: KnowledgeStoreMigrationSource[]): string {
  const plan = knowledgeStoreMigrationPlan({
    schemaVersion: 1,
    projectId: "prj_plan_format",
    repositoryId: "prj_plan_format",
    baseBranch: "main",
    baseRevision: "a".repeat(40),
    publicationPullRequests: [],
    items: sources.map((from, index) => ({
      itemId: `normalization_result_${index}`,
      kind: "normalization_result",
      path: `.lervo/knowledge/document-normalizations/${index}.yaml`,
      contentHash: `sha256:${"b".repeat(64)}`,
      byteCount: 1,
      title: null,
      companions: [],
      from,
    })),
    pendingCandidateIds: [],
    inboundLinks: [],
    history: [],
  });
  return formatKnowledgeStoreMigrationPlan({ plan, blockers: [], recorded: false, remoteOnly: [] });
}

it("counts the records no commit holds apart from the pull requests' items", () => {
  const text = planText({ source: "base_tree" }, { source: "checkout" }, { source: "checkout" });
  expect(text).toContain(`${line}: 2 item(s)`);
  expect(text).toContain("From open publication pull requests: 0 item(s) in none");
});

it("does not name them when every item is on the base branch", () => {
  expect(planText({ source: "base_tree" })).not.toContain(line);
});
