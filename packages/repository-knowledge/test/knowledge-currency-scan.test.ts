import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it } from "vitest";

import {
  createKnowledgeInstructionBridgePlan,
  inspectRepositoryKnowledgeCurrency,
  measureProcessCost,
  scanCompleteConfiguredRepositoryKnowledge,
} from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("reads the repository again only for the closing check, also while a bridge is pending", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-currency-scan-"));
  roots.push(root);
  await writeFile(resolve(root, "AGENTS.md"), "# Agent instructions\n\nCanonical policy.\n");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_currency_scan" }));
  const { scan } = await scanCompleteConfiguredRepositoryKnowledge(root);
  const input = { repositoryRoot: root, provider: "claude", preparedScan: scan } as const;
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
