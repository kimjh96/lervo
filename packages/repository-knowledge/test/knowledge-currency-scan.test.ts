import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it } from "vitest";

import {
  createKnowledgeInstructionBridgePlan,
  inspectConfiguredDocumentNormalization,
  inspectRepositoryKnowledgeCurrency,
  lintRepositoryKnowledge,
  measureProcessCost,
  scanCompleteConfiguredRepositoryKnowledge,
} from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** An initialized repository whose one document no normalization has recorded yet. */
async function repositoryWithPendingDocument(): Promise<{ root: string; document: string }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-currency-scan-"));
  roots.push(root);
  const document = resolve(root, "docs/operations/new.md");
  await mkdir(resolve(root, "docs/operations"), { recursive: true });
  await writeFile(resolve(root, "AGENTS.md"), "# Agent instructions\n\nCanonical policy.\n");
  await writeFile(document, "# New operation\n\nRestart the service after an upgrade.\n");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_currency_scan" }));
  return { root, document };
}

it("reads the repository again only for the closing check, also while a bridge is pending", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-currency-scan-"));
  roots.push(root);
  await writeFile(resolve(root, "AGENTS.md"), "# Agent instructions\n\nCanonical policy.\n");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_currency_scan" }));
  const { scan } = await scanCompleteConfiguredRepositoryKnowledge(root);
  const input = {
    repositoryRoot: root,
    provider: "claude",
    preparedScan: scan,
    documentFacts: undefined,
  } as const;
  // The pending bridge writes CLAUDE.md, so its plan has to check the document layout.
  const bridge = await createKnowledgeInstructionBridgePlan(input);
  expect(bridge.operations.map((operation) => operation.action)).toContain("create");
  expect(bridge).toEqual(
    await createKnowledgeInstructionBridgePlan({ repositoryRoot: root, provider: "claude" }),
  );

  const { value, cost } = await measureProcessCost(() =>
    inspectRepositoryKnowledgeCurrency(root, { preparedScan: scan }),
  );
  expect(value.reasons).toContain("instruction_bridge_pending");
  const scans = Object.entries(cost.scopes).flatMap(([name, scope]) =>
    name.split("/").at(-1) === "scan" ? [[name, scope.calls]] : [],
  );
  expect(scans).toEqual([["scan", 1]]);
});

it("answers from a prepared normalization what it answers from its own", async () => {
  const { root } = await repositoryWithPendingDocument();
  const { scan } = await scanCompleteConfiguredRepositoryKnowledge(root);
  const preparedNormalization = await inspectConfiguredDocumentNormalization({
    repositoryRoot: root,
    preparedScan: scan,
  });
  expect(preparedNormalization.pendingDocuments).toContain("docs/operations/new.md");
  const own = await inspectRepositoryKnowledgeCurrency(root, { preparedScan: scan });
  expect(own.reasons).toContain("normalization_pending");
  expect(
    await inspectRepositoryKnowledgeCurrency(root, { preparedScan: scan, preparedNormalization }),
  ).toEqual(own);
});

it("reports a stale rewrite from the records of the prepared normalization", async () => {
  const { root } = await repositoryWithPendingDocument();
  const { scan } = await scanCompleteConfiguredRepositoryKnowledge(root);
  const prepared = await inspectConfiguredDocumentNormalization({
    repositoryRoot: root,
    preparedScan: scan,
  });
  const path = "docs/operations/new.md";
  const staleReported = async (status: "current" | "stale") => {
    const record = { path, recordId: null, status, outputPaths: [path], reviewedRewritePaths: [] };
    const { issues } = await lintRepositoryKnowledge(root, {
      preparedScan: scan,
      preparedNormalization: { ...prepared, records: [record] },
    });
    return issues
      .filter((issue) => issue.code === "document_normalization_stale")
      .map((issue) => issue.path);
  };
  expect(await staleReported("stale")).toEqual([path]);
  expect(await staleReported("current")).toEqual([]);
});

it("names a change made after the prepared scan, and only then", async () => {
  const { root, document } = await repositoryWithPendingDocument();
  const { scan } = await scanCompleteConfiguredRepositoryKnowledge(root);
  const inspect = () => inspectRepositoryKnowledgeCurrency(root, { preparedScan: scan });
  const unchanged = await inspect();
  expect(unchanged.reasons).not.toContain("knowledge_snapshot_changed");
  await appendFile(document, "\nAn edit after the scan.\n");
  expect(await inspect()).toEqual({
    ...unchanged,
    reasons: [...unchanged.reasons, "knowledge_snapshot_changed"],
  });
});
