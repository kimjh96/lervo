// pli_f7477c9b: a context-quality observation covers every owner rule the store delivers. The
// Mac's store held 67 active rules on 2026-12-10, and the observation refused every count past 64.
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS } from "@lervo/schemas";
import * as recording from "../src/context-quality-recording.js";
import {
  prepareRepositoryQualityContext,
  type RepositoryQualityInput,
} from "../src/repository-quality-context.js";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const rule = (index: number) => ({
  ruleId: `rule_${index.toString(16).padStart(24, "0")}`,
  bytes: new TextEncoder().encode(`# Rule ${index}\nFull action ${index}.`),
});

async function observe(ruleCount: number, instructionMaximumBytes: number, evidence?: string) {
  vi.spyOn(recording, "beginContextQualityStorageOpening").mockResolvedValue({
    status: "available",
    reportWriting: false,
  });
  const root = await mkdtemp(resolve(tmpdir(), "lervo-quality-rule-count-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_rule_count" }));
  if (evidence !== undefined) await writeFile(resolve(root, "README.md"), evidence);
  const input: RepositoryQualityInput = {
    repositoryRoot: root,
    origin: "terminal",
    recordObservation: false,
    task: {
      intent: "Read current state",
      continuation: "",
      targetPaths: [],
      artifactKinds: [],
      requestedActions: ["repository.read"],
      conversationLocale: "ko",
      publicationLocale: "en",
      retrievalLanguages: ["en"],
    },
    instructionMaximumBytes,
    evidenceMaximumBytes: evidence === undefined ? 0 : 4096,
    retrieval: evidence === undefined ? "not_run" : "completed",
    candidates:
      evidence === undefined
        ? []
        : [
            {
              path: "README.md",
              contentHash: `sha256:${createHash("sha256").update(evidence).digest("hex")}`,
            },
          ],
    sourceSnapshotId: "snapshot_rule_count",
    retrievalBuildId: "fixture_v1",
    storeRules: async () => Array.from({ length: ruleCount }, (_, index) => rule(index)),
  };
  return prepareRepositoryQualityContext(input);
}

it("observes every one of 67 store rules as a loaded obligation", async () => {
  const { plan } = (await observe(67, 64 * 1024)).result;
  expect(plan).not.toBeNull();
  const rules = plan!.obligations.filter((item) => item.authorityClass === "reviewed_scope");
  expect(rules).toHaveLength(67);
  expect(plan!.coverage.loaded).toBe(plan!.coverage.required);
  expect(plan!.coverage.required).toBeGreaterThanOrEqual(67);
  expect(plan!.coverage.missingRuleIds).toEqual([]);
  // The fixture runs no retrieval, so the plan names that gap, but none about the rules.
  for (const code of ["context_required_section_missing", "context_budget_exceeded"] as const)
    expect(plan!.reasonCodes).not.toContain(code);
});

// Orin's review of 3c996c8da: evidence once stopped at 64 sections, so past 64 rules a candidate
// vanished while the status and reason codes stayed the same. Count the passage itself.
it("keeps a retrieved passage when the rules alone pass 64 sections", async () => {
  const { result, passages } = await observe(
    67,
    64 * 1024,
    "# Current state\n\nRead current state from the workstream.\n",
  );
  expect(result.plan).not.toBeNull();
  expect(passages.map((passage) => passage.path)).toEqual(["README.md"]);
  expect(passages[0]!.sections.length).toBeGreaterThan(0);
});

it("names every rule past the byte bound as missing, never as loaded", async () => {
  const { plan } = (await observe(67, 512)).result;
  expect(plan).not.toBeNull();
  expect(plan!.status).not.toBe("ready");
  expect(plan!.reasonCodes).toContain("context_required_section_missing");
  expect(plan!.coverage.missingRuleIds.length).toBeGreaterThan(64);
  expect(plan!.coverage.loaded + plan!.coverage.missingRuleIds.length).toBe(
    plan!.coverage.required,
  );
});

it("refuses an observation past its obligation bound without a plan", async () => {
  const { result } = await observe(MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS + 1, 64 * 1024);
  expect(result.status).toBe("unavailable");
  expect(result.plan).toBeNull();
});
