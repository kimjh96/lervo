import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { documentFreshnessAttentionSources } from "@lervo/repository-knowledge-runtime";
import { createOperatingAttentionReport } from "../src/operating-attention-projection.js";
import { healthFreshnessCandidate } from "./repository-health-freshness-fixture.js";
import { formatRepositoryHealth } from "../src/repository-health-format.js";
import { projectHealthFreshness } from "../src/repository-health-freshness.js";
import type { HealthProjectionSources } from "../src/repository-health-projection.js";
import { healthNow, healthyProjection } from "./repository-health-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it.each([17, 300])(
  "classifies all %i held freshness candidates as Lervo debt before the report cap",
  async (count) => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-health-candidates-"));
    roots.push(root);
    for (let i = 0; i < count; i++) {
      const candidateId = `kfresh_${i.toString(16).padStart(24, "0")}`;
      const candidate = healthFreshnessCandidate({
        candidateId,
        updatedAt: new Date(healthNow.getTime() - i * 1000).toISOString(),
      });
      if (i < count - 1) for (const hunk of candidate.hunks) hunk.ownership = "lervo_managed";
      const directory = resolve(
        root,
        ".lervo/state/knowledge/freshness-candidates",
        candidateId.slice(7, 9),
      );
      await mkdir(directory, { recursive: true });
      await writeFile(resolve(directory, `${candidateId}.json`), JSON.stringify(candidate));
    }
    const documentFreshness = await documentFreshnessAttentionSources(root, healthNow);
    expect(documentFreshness.held).toHaveLength(count);
    const report = createOperatingAttentionReport({
      projectId: "prj_health",
      workstream: null,
      workstreamFreshness: null,
      canonicalization: { coverage: "complete", candidates: [] },
      knowledgeLifecycle: { coverage: "cached", issues: [] },
      documentFreshness,
      observedAt: healthNow,
    });
    // ADR-0561: user-owned bytes no longer make a held candidate owner work.
    expect(report.summary).toMatchObject({
      totalCount: count,
      userActionCount: 0,
      truncatedCount: Math.max(0, count - 256),
    });
    expect(report.items.every((item) => item.requiresUserAction === false)).toBe(true);
    expect(report.items[0]!.attribution!.inspectCommand).toContain(
      "lervo knowledge freshness review",
    );
  },
);

describe("ADR-0716 suspicion queue in repository health", () => {
  it("projects the queue, flags a six-hour stall, and names its cause and next command", () => {
    const now = new Date("2026-12-05T12:00:00.000Z");
    const cycle = (
      lastCycleAt: string,
      staleCount: number,
      observationKey: string | null = null,
    ) => ({
      lastCycleAt,
      observationKey,
      summary: {
        staleCount,
        safetyCount: 0,
        awaitingReviewCount: 0,
        appliedRecentPaths: [],
        blocked: false,
      },
      suspicionQueue: {
        resident: { status: "checked" },
        droppedSetCount: 3,
        uncheckedCount: 1,
      },
    });
    const stalled = projectHealthFreshness({
      now,
      staleness: null,
      headRevision: null,
      lifecycle: null,
      freshnessCycle: cycle("2026-12-05T04:00:00.000Z", 2),
    } as unknown as HealthProjectionSources);
    expect(stalled.value?.suspicionQueue).toEqual({
      findings: 2,
      unchecked: 1,
      dropped: 3,
      resident: "checked",
      stalledMilliseconds: 8 * 60 * 60 * 1000,
    });
    expect(stalled.status).toBe("gap");
    const recent = projectHealthFreshness({
      now,
      staleness: null,
      headRevision: null,
      lifecycle: null,
      freshnessCycle: cycle("2026-12-05T11:00:00.000Z", 2),
    } as unknown as HealthProjectionSources);
    expect(recent.value?.suspicionQueue?.stalledMilliseconds).toBeNull();
    // A closed fence waits for a change, a hold, or a retry and writes nothing; it is not a stall.
    const waiting = projectHealthFreshness({
      now,
      staleness: null,
      headRevision: null,
      lifecycle: null,
      freshnessCycle: cycle("2026-12-05T04:00:00.000Z", 2, "sha256:fence"),
    } as unknown as HealthProjectionSources);
    expect(waiting.value?.suspicionQueue?.stalledMilliseconds).toBeNull();
    const projection = healthyProjection();
    projection.measures.freshness = stalled;
    expect(formatRepositoryHealth(projection, now)).toContain(
      "Lervo health: 2 freshness findings, 1 changes unchecked, 3 suspicion sets dropped; freshness cycle. The stage has not run for 8h (resident checked); see lervo knowledge convergence status.",
    );
  });
});
