import type { EventEnvelope } from "@lervo/schemas";
import type { RepositoryLayoutMigrationPlan } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  projectRepositoryHealth,
  type HealthProjectionSources,
} from "../src/repository-health-projection.js";
import {
  healthActivity,
  readHealthEventHistory,
  recordedConvergenceStops,
} from "../src/repository-health-events.js";
import { createOperatingAttentionReport } from "../src/operating-attention-projection.js";
import { formatRepositoryHealth } from "../src/repository-health-format.js";
import { validHealthProjection } from "../src/repository-health-validation.js";
import { healthNow, healthRevision } from "./repository-health-fixture.js";
import { healthFreshnessCandidate } from "./repository-health-freshness-fixture.js";

function sources(): HealthProjectionSources {
  return {
    now: healthNow,
    repositoryRevision: healthRevision,
    headRevision: "a".repeat(40),
    resident: {
      status: "healthy",
      state: "idle",
      heartbeatAt: healthNow.toISOString(),
      reason: null,
    },
    maintenance: {
      observedAt: healthNow.toISOString(),
      status: {
        state: "idle",
        reason: null,
        transport: "ready",
        outstanding: 0,
        oldestAgeMilliseconds: null,
        activeStage: null,
        debtCounts: null,
        lastVerifiedCurrency: null,
      },
    },
    continuity: null,
    staleness: {
      schemaVersion: 1,
      kind: "document_staleness.report",
      evaluator: "lervo.document-staleness.v1",
      status: "observed",
      currentRevision: "a".repeat(40),
      evaluatedAt: healthNow.toISOString(),
      coverage: "complete",
      counts: {
        documents: 1690,
        evaluated: 186,
        current: 115,
        stale: 71,
        unknown: 0,
        unevaluated: 1504,
      },
      stale: [],
      unknown: [],
      truncated: { stale: 0, unknown: 0 },
    },
    freshnessCycle: {
      lastCycleAt: healthNow.toISOString(),
      summary: {
        staleCount: 74,
        safetyCount: 1,
        awaitingReviewCount: 1,
        appliedRecentPaths: [],
        blocked: true,
      },
    },
    captureObservedAt: healthNow.toISOString(),
    attention: createOperatingAttentionReport({
      projectId: "prj_health",
      workstream: null,
      workstreamFreshness: null,
      canonicalization: { coverage: "complete", candidates: [] },
      knowledgeLifecycle: { coverage: "cached", issues: [] },
      observedAt: healthNow,
    }),
    layout: {
      deferredDocuments: [],
      deferredDocumentCount: 0,
      coverage: { complete: true },
    } as unknown as RepositoryLayoutMigrationPlan,
    history: folded([]),
  };
}

function event(
  type: string,
  seq: number,
  occurredAt: string,
  payload: Record<string, unknown>,
): EventEnvelope {
  return { type, seq, occurredAt, payload } as EventEnvelope;
}

/** The history a forward-only store over `stored` yields, so stage records fold as in a read. */
function folded(stored: EventEnvelope[], now = healthNow) {
  return readHealthEventHistory(
    {
      list: ({ afterSeq = 0, limit = 1000, types } = {}) =>
        stored
          .filter(
            (item) => item.seq > afterSeq && (types === undefined || types.includes(item.type)),
          )
          .slice(0, limit),
    },
    now,
  );
}

afterEach(() => vi.unstubAllEnvs());

describe("health projection from recorded sources", () => {
  it.each(["missing", "revision_changed", "expired"])(
    "retains independent cycle safety evidence when evaluation is %s",
    (reason) => {
      const input = sources();
      if (reason === "missing") input.staleness = null;
      else if (reason === "revision_changed") input.staleness!.currentRevision = "b".repeat(40);
      else input.staleness!.evaluatedAt = "2026-10-01T00:00:00Z";
      input.freshnessCycle!.summary.firstSafetyPath = "AGENTS.md";
      expect(projectRepositoryHealth(input).measures.freshness).toMatchObject({
        coverage: "partial",
        value: {
          stale: 74,
          verificationDue: null,
          evaluated: null,
          cycleStale: 74,
          safety: 1,
          firstSafetyPath: "AGENTS.md",
        },
      });
      input.freshnessCycle!.lastCycleAt = "2026-10-01T00:00:00Z";
      expect(projectRepositoryHealth(input).measures.freshness).toMatchObject({
        status: "unknown",
        value: null,
      });
    },
  );

  it("calls an empty queue partial only while a due cycle has not scanned the repository", () => {
    const input = sources();
    const measure = (state: "idle" | "running" | "busy", scanMinutes: number) => {
      input.resident!.state = state;
      input.maintenance!.scannedAt = new Date(
        healthNow.getTime() - scanMinutes * 60_000,
      ).toISOString();
      return projectRepositoryHealth(input).measures.convergence;
    };
    for (const state of ["running", "busy"] as const) {
      expect(measure(state, 20)).toMatchObject({ status: "within_target", coverage: "complete" });
      expect(measure(state, 21)).toMatchObject({
        status: "within_target",
        coverage: "partial",
        reason: "repository_scan_pending",
        value: { state: "idle" },
      });
    }
    // An idle resident has nothing to look at, however long ago it last scanned.
    expect(measure("idle", 600)).toMatchObject({ status: "within_target", coverage: "complete" });
    // A stop the queue holds stays a stop, whatever the age of the scan.
    input.maintenance!.status.state = "attention_required";
    expect(measure("running", 600)).toMatchObject({ status: "gap", coverage: "complete" });
  });

  it("counts held freshness and capture as Lervo debt and marks missing sources partial", () => {
    const input = sources();
    input.attention = createOperatingAttentionReport({
      projectId: "prj_health",
      workstream: null,
      workstreamFreshness: null,
      canonicalization: { coverage: "complete", candidates: [] },
      knowledgeLifecycle: { coverage: "cached", issues: [] },
      documentFreshness: {
        held: [{ ...healthFreshnessCandidate({}), retryAt: null, waitsForDailyBudget: false }],
        applied: [],
        zeroSuccessHold: null,
        debt: [],
      },
      instructionCapture: {
        candidates: [],
        held: [],
        applied: { rules: [], totalCount: 0 },
        authorityBlocked: { since: "2026-10-01T00:00:00Z", queuedCount: 1 },
      },
      observedAt: healthNow,
    });
    expect(projectRepositoryHealth(input).measures.lervoDebt).toMatchObject({
      status: "gap",
      // Knowledge convergence was not read, so the count is a lower bound.
      coverage: "partial",
      value: {
        count: 2,
        oldestSince: "2026-10-01T00:00:00Z",
        topReason: expect.any(String),
        credentials: [],
      },
    });
    // Lifecycle work is ordinary agent work, not debt.
    input.attention = createOperatingAttentionReport({
      projectId: "prj_health",
      workstream: null,
      workstreamFreshness: null,
      canonicalization: { coverage: "complete", candidates: [] },
      knowledgeLifecycle: {
        coverage: "cached",
        issues: [{ code: "normalization_required", command: "lervo knowledge status" }],
      },
      observedAt: healthNow,
    });
    expect(projectRepositoryHealth(input).measures.lervoDebt).toMatchObject({
      status: "within_target",
      coverage: "partial",
      value: { count: 0 },
    });
  });

  it("keeps no owner work and marks a truncated attention report partial", () => {
    const input = sources();
    const report = createOperatingAttentionReport({
      projectId: "prj_health",
      workstream: null,
      workstreamFreshness: null,
      canonicalization: { coverage: "complete", candidates: [] },
      knowledgeLifecycle: {
        coverage: "cached",
        issues: Array.from({ length: 300 }, (_, i) => ({
          code: "turn_approval_pending",
          command: `lervo workstream current --context ${i}`,
        })),
      },
      documentFreshness: { held: [], applied: [], zeroSuccessHold: null, debt: [] },
      instructionCapture: { candidates: [], held: [], applied: { rules: [], totalCount: 0 } },
      knowledgeConvergence: { owner: null },
      observedAt: healthNow,
    });
    // ADR-0561: a stored pending_user_approval declaration is Lervo work, never owner review.
    expect(report.summary).toMatchObject({ userActionCount: 0, truncatedCount: 44 });
    input.attention = report;
    expect(projectRepositoryHealth(input).measures.lervoDebt).toMatchObject({
      coverage: "partial",
      value: { count: 0, credentials: [] },
    });
  });

  it("does not close a current stop or count Find events using future event timestamps", () => {
    const input = sources();
    input.history = folded([
      event("repository.knowledge.stage.recorded", 1, "2026-10-31T01:00:00Z", {
        obligationId: "one",
        state: "waiting_authority",
      }),
      event("repository.knowledge.stage.recorded", 2, "2026-11-01T01:00:00Z", {
        obligationId: "one",
        state: "current",
      }),
      event("context.injected", 3, "2026-11-01T01:00:00Z", {}),
      event("context.referenced", 4, "2026-11-01T01:00:00Z", {}),
      event("terminal.context.prepared", 5, "2026-11-01T01:00:00Z", {}),
    ]);
    expect(recordedConvergenceStops(input.history!, healthNow)).toEqual([
      { since: "2026-10-31T01:00:00Z", until: null, state: "waiting_authority", reason: null },
    ]);
    expect(projectRepositoryHealth(input).measures.find.value).toMatchObject({
      lastInjectedAt: null,
      referencedCount: 0,
      terminalPreparedCount: 0,
    });
  });
  it("calls only the stage's findings stale and counts verification due apart (ADR-0887)", () => {
    const result = projectRepositoryHealth(sources());
    expect(result.measures.freshness.value).toMatchObject({
      stale: 74,
      verificationDue: 71,
      evaluated: 186,
      unevaluated: 1504,
      cycleStale: 74,
      blocked: true,
    });
    expect(result.measures.brokenLinks).toMatchObject({
      status: "unknown",
      value: null,
      reason: "link_web_unavailable",
    });
    // ADR-0551: broken links and unlinked amendments are gaps.
    const linked = sources();
    const web = {
      observedAt: healthNow.toISOString(),
      brokenCount: 0,
      missingBacklinkCount: 0,
      orphanCount: 0,
      truncatedCount: 0,
    };
    linked.linkWeb = web;
    expect(projectRepositoryHealth(linked).measures.brokenLinks).toMatchObject({
      status: "within_target",
      value: { count: 0, missingBacklinkCount: 0, orphanCount: 0 },
    });
    linked.linkWeb = { ...web, missingBacklinkCount: 2 };
    const gap = projectRepositoryHealth(linked);
    expect(gap.measures.brokenLinks.status).toBe("gap");
    expect(formatRepositoryHealth(gap, healthNow)).toContain(
      "0 broken links, 2 amendments not linked back; freshness cycle.",
    );
    // A web that could not be brought to the checkout counts nothing, which is never zero.
    linked.linkWeb = { failure: "refused" };
    const uncounted = projectRepositoryHealth(linked);
    expect(uncounted.measures.brokenLinks).toMatchObject({
      status: "unknown",
      value: null,
      reason: "relation_web_stale",
      source: [".lervo/state/relation-web.sqlite"],
    });
    expect(formatRepositoryHealth(uncounted, healthNow)).toContain(
      "brokenLinks: relation_web_stale",
    );
    linked.linkWeb = { ...web, observedAt: "2026-10-01T00:00:00Z" };
    expect(projectRepositoryHealth(linked).measures.brokenLinks.status).toBe("unknown");
    const missing = sources();
    missing.staleness = null;
    missing.maintenance = null;
    expect(projectRepositoryHealth(missing).measures.freshness.value).toMatchObject({
      stale: 74,
      verificationDue: null,
      cycleStale: 74,
      safety: 1,
    });
    expect(projectRepositoryHealth(missing).measures.convergence.status).toBe("unknown");
    const stale = sources();
    stale.staleness!.evaluatedAt = "2026-10-01T00:00:00Z";
    expect(projectRepositoryHealth(stale).measures.freshness).toMatchObject({
      status: "gap",
      coverage: "partial",
      value: { stale: 74, verificationDue: null, cycleStale: 74 },
    });
  });

  it("carries what the failed verification command printed (ADR-0921)", () => {
    const input = sources();
    const output = { stderr: "Error: Bun 1.3.3 is unavailable", stdout: "" };
    Object.assign(input.maintenance!.status, {
      state: "attention_required",
      reason: "knowledge_verification_failed",
      verificationFailure: {
        suiteId: "repository.default",
        commandId: "prepare",
        status: "failed",
        exitCode: 1,
        durationMs: 59,
        output,
      },
    });
    expect(projectRepositoryHealth(input).measures.convergence.value).toMatchObject({
      failureOutput: output,
    });
  });

  it("uses stage stop time rather than obligation age and leaves attention appearance unknown", () => {
    const input = sources();
    input.history = folded([
      event("repository.knowledge.stage.recorded", 1, "2026-10-18T04:46:00Z", {
        obligationId: "one",
        state: "attention_required",
        failureCode: "document_directory_file_capacity_exceeded",
      }),
      event("repository.knowledge.stage.recorded", 2, "2026-10-20T04:46:00Z", {
        obligationId: "one",
        state: "attention_required",
        failureCode: "document_directory_file_capacity_exceeded",
      }),
    ]);
    input.maintenance!.status.state = "attention_required";
    input.maintenance!.status.reason = "document_directory_file_capacity_exceeded";
    input.maintenance!.status.oldestAgeMilliseconds = 99_999_999_999;
    const result = projectRepositoryHealth(input);
    expect(result.measures.convergence.value).toMatchObject({
      since: "2026-10-18T04:46:00Z",
      owner: "resident",
      recovery: "none recorded (lervo knowledge convergence status)",
    });
    expect(result.measures.longestStop).toMatchObject({
      coverage: "partial",
      reason: "attention_appearance_unrecorded",
      value: { reportedAt: null, unreportedMilliseconds: null },
    });
    const stopped = recordedConvergenceStops(input.history!, healthNow);
    expect(stopped).toHaveLength(1);
  });

  it("keeps the stop measures when only the activity part is bounded (ADR-0804)", () => {
    const input = sources();
    const stopped = {
      obligationId: "one",
      state: "attention_required",
      failureCode: "document_directory_file_capacity_exceeded",
    };
    const full = folded([
      event("repository.knowledge.stage.recorded", 1, "2026-10-18T04:46:00Z", stopped),
      event("repository.knowledge.stage.recorded", 2, "2026-10-20T04:46:00Z", stopped),
    ]);
    input.history = { ...full, stagesComplete: true, activityComplete: false };
    input.maintenance!.status.state = "attention_required";
    input.maintenance!.status.reason = "document_directory_file_capacity_exceeded";
    const result = projectRepositoryHealth(input);
    expect(result.measures.find.value).toBeNull();
    expect(result.measures.convergence.value).toMatchObject({ since: "2026-10-18T04:46:00Z" });
    expect(result.measures.longestStop).toMatchObject({
      coverage: "partial",
      reason: "event_history_unavailable_or_bounded",
      value: { since: "2026-10-18T04:46:00Z", reportedAt: null, unreportedMilliseconds: null },
    });
  });

  it("keeps the earlier of two closed stops of equal length (ADR-0804)", () => {
    const input = sources();
    const stage = (seq: number, occurredAt: string, obligationId: string, state: string) =>
      event("repository.knowledge.stage.recorded", seq, occurredAt, {
        obligationId,
        state,
        failureCode: state === "current" ? null : "document_directory_file_capacity_exceeded",
      });
    input.history = folded([
      stage(1, "2026-10-26T00:00:00Z", "one", "attention_required"),
      stage(2, "2026-10-27T00:00:00Z", "one", "current"),
      stage(3, "2026-10-28T00:00:00Z", "two", "attention_required"),
      stage(4, "2026-10-29T00:00:00Z", "two", "current"),
    ]);
    expect(projectRepositoryHealth(input).measures.longestStop.value).toMatchObject({
      since: "2026-10-26T00:00:00Z",
      ageMilliseconds: 86_400_000,
    });
  });

  it("reads from prepared turns whether a stop of the last seven days was shown (ADR-0852)", () => {
    const input = sources();
    const stop = (seq: number, at: string, state = "attention_required") =>
      event("repository.knowledge.stage.recorded", seq, at, {
        obligationId: "one",
        state,
        failureCode: "knowledge_verification_failed",
      });
    const turn = (seq: number, at: string, schemaVersion: number, shown: boolean) =>
      ({
        ...event("terminal.context.prepared", seq, at, {
          ...(shown ? { convergenceStopShown: { since: null, reason: "x" } } : {}),
        }),
        schemaVersion,
      }) as EventEnvelope;
    // A longer stop that ended more than seven days ago is not counted.
    const old = [stop(1, "2026-10-01T00:00:00Z"), stop(2, "2026-10-20T00:00:00Z", "current")];
    const recent = [stop(3, "2026-10-28T00:00:00Z"), stop(4, "2026-10-29T00:00:00Z", "current")];
    input.maintenance!.status.state = "current";
    const longest = (events: EventEnvelope[]) => {
      input.history = folded([...old, ...recent, ...events]);
      return projectRepositoryHealth(input).measures.longestStop;
    };

    // Shown from the first turn during the stop that carried a stop line.
    expect(
      longest([
        turn(5, "2026-10-27T23:00:00Z", 26, false),
        turn(6, "2026-10-28T00:30:00Z", 27, false),
        turn(7, "2026-10-28T01:30:00Z", 27, true),
        turn(8, "2026-10-28T02:30:00Z", 26, false),
      ]),
    ).toMatchObject({
      status: "gap",
      coverage: "complete",
      value: {
        since: "2026-10-28T00:00:00Z",
        ageMilliseconds: 86_400_000,
        reportedAt: "2026-10-28T01:30:00Z",
        unreportedMilliseconds: 5_400_000,
      },
    });
    // No turn during it carried one: never shown, for the whole stop.
    expect(longest([turn(6, "2026-10-28T00:30:00Z", 27, false)])).toMatchObject({
      coverage: "complete",
      value: { reportedAt: null, unreportedMilliseconds: 86_400_000 },
    });
    // A turn below schema 27 before any shown one could not say, so reporting is unknown.
    expect(
      longest([
        turn(6, "2026-10-28T00:30:00Z", 26, false),
        turn(7, "2026-10-28T01:30:00Z", 27, true),
      ]),
    ).toMatchObject({
      coverage: "partial",
      reason: "attention_appearance_unrecorded",
      value: { reportedAt: null, unreportedMilliseconds: null },
    });
    // A line carried after the stop ended never shows it: it was shown to no one while it lasted.
    expect(longest([turn(6, "2026-10-29T00:30:00Z", 27, true)])).toMatchObject({
      coverage: "complete",
      value: { reportedAt: null, unreportedMilliseconds: 86_400_000 },
    });
    // Turns that were not all read cannot say a recent stop went unshown.
    longest([turn(6, "2026-10-28T00:30:00Z", 27, false)]);
    input.history!.activityComplete = false;
    expect(projectRepositoryHealth(input).measures.longestStop).toMatchObject({
      coverage: "partial",
      reason: "event_history_unavailable_or_bounded",
      value: { reportedAt: null, unreportedMilliseconds: null },
    });
    // Over incomplete stages a longer stop may lie in the missing events, so it is unknown.
    input.history!.stagesComplete = false;
    expect(projectRepositoryHealth(input).measures.longestStop).toMatchObject({
      status: "unknown",
      coverage: "unknown",
      reason: "event_history_unavailable_or_bounded",
      value: null,
    });
  });

  it("counts only the seven-day window and never calls bounded partial history zero", () => {
    const input = sources();
    input.history!.activity = [
      event("context.referenced", 1, "2026-10-01T00:00:00Z", {}),
      event("context.injected", 2, "2026-10-30T00:00:00Z", {}),
      event("context.referenced", 3, "2026-10-31T01:00:00Z", {}),
      event("terminal.context.prepared", 4, "2026-10-31T01:10:00Z", {}),
    ].map(healthActivity);
    expect(projectRepositoryHealth(input).measures.find.value).toMatchObject({
      referencedCount: 1,
      terminalPreparedCount: 1,
      lastInjectedAt: "2026-10-30T00:00:00Z",
    });
    input.history!.activityComplete = false;
    expect(projectRepositoryHealth(input).measures.find).toMatchObject({
      status: "unknown",
      value: null,
    });
    const endless = (type: string) => {
      let calls = 0;
      const history = readHealthEventHistory(
        {
          list: ({ afterSeq = 0, limit = 1000 } = {}) => {
            calls++;
            return Array.from({ length: limit }, (_, i) =>
              event(type, afterSeq + i + 1, healthNow.toISOString(), {}),
            );
          },
        },
        healthNow,
      );
      return { stages: history.stagesComplete, activity: history.activityComplete, calls };
    };
    // A forward-only read never reaches the end of an endless store, so neither part is whole.
    const partial = { stages: false, activity: false, calls: 250 };
    expect(endless("repository.knowledge.stage.recorded")).toEqual(partial);
    expect(endless("context.referenced")).toEqual(partial);
  });

  it("proves Find from terminal turns that select and cite governing documents", () => {
    const input = sources();
    const turn = (seq: number, selectedCount: number, pathMentionCount: number) =>
      healthActivity(
        event("terminal.turn.observed", seq, "2026-10-30T00:00:00Z", {
          selectedCount,
          pathMentionCount,
        }),
      );
    input.history!.activity = [turn(1, 0, 0), turn(2, 2, 0), turn(3, 0, 0)];
    const unproven = projectRepositoryHealth(input).measures.find;
    expect(unproven).toMatchObject({
      status: "gap",
      value: { turnCount: 3, selectedTurnCount: 1, pathMentionCount: 0 },
    });
    expect(formatRepositoryHealth(projectRepositoryHealth(input), healthNow)).toContain(
      "1/3 turns selected governing documents, 0 cited",
    );
    // A turn whose last message was unavailable cited an unknown number, not 0.
    const unread = healthActivity(
      event("terminal.turn.observed", 4, "2026-10-30T00:00:00Z", {
        selectedCount: 1,
        pathMentionCount: 0,
        referenceTelemetry: "unavailable",
      }),
    );
    const partly = projectRepositoryHealth({
      ...input,
      history: { ...input.history!, activity: [...input.history!.activity, unread] },
    });
    expect(partly.measures.find.value).toMatchObject({
      pathMentionCount: 0,
      pathMentionUnknownTurnCount: 1,
    });
    expect(validHealthProjection(partly)).toBe(true);
    expect(formatRepositoryHealth(partly, healthNow)).toContain(
      "2/4 turns selected governing documents, 0 cited, unknown for 1 turns",
    );
    // ADR-0852, section 5: each count over its own denominator, with its unknowns apart.
    input.governance = {
      namedTurnCount: 6,
      noQueryTurnCount: 2,
      queryUnknownTurnCount: 1,
      governedTurnCount: 4,
      missedTurnCount: 3,
      missedUnknownTurnCount: 1,
    };
    expect(formatRepositoryHealth(projectRepositoryHealth(input), healthNow)).toContain(
      "; 2/6 turns changed canon-named paths without a query, 1 unknown; 3/4 turns missed the canon they selected, 1 unknown",
    );
    // No turn changed a canon-named path: the check adds nothing.
    input.governance = { ...input.governance, namedTurnCount: 0 };
    expect(formatRepositoryHealth(projectRepositoryHealth(input), healthNow)).not.toContain(
      "canon-named",
    );
    // A turn with a checkout Lervo could not read shows even when no named path changed.
    const untold = { ...input, governance: { ...input.governance, untoldTurnCount: 2 } };
    expect(formatRepositoryHealth(projectRepositoryHealth(untold), healthNow)).toContain(
      "; 2 turns with changes Lervo could not read",
    );
    // ADR-1023: so does a turn whose code paths could not be judged.
    const unjudged = {
      ...input,
      governance: { ...input.governance, codePathsUnknownTurnCount: 3 },
    };
    expect(formatRepositoryHealth(projectRepositoryHealth(unjudged), healthNow)).toContain(
      "; code_paths_unjudged: 3 turns, because a document layout or knowledge policy did not read",
    );
    // ADR-0862: the named share shows only when a recorded turn counted code paths.
    expect(formatRepositoryHealth(projectRepositoryHealth(input), healthNow)).not.toContain(
      "changed code paths named by canon",
    );
    input.governance = {
      ...input.governance,
      namedTurnCount: 6,
      codePathCount: 192,
      namedPathCount: 41,
    };
    expect(projectRepositoryHealth(input).measures.find.value).toMatchObject({
      codePathCount: 192,
      namedPathCount: 41,
    });
    expect(formatRepositoryHealth(projectRepositoryHealth(input), healthNow)).toContain(
      "3/4 turns missed the canon they selected, 1 unknown; 41/192 changed code paths named by canon",
    );
    // pli_ae97be49: counts that began later than the seven days say how far back they reach.
    expect(formatRepositoryHealth(projectRepositoryHealth(input), healthNow)).not.toContain(
      "turn checks counted only",
    );
    const countedSince = new Date(healthNow.getTime() - 61 * 3_600_000).toISOString();
    const shorter = { ...input, governance: { ...input.governance, countedSince } };
    expect(validHealthProjection(projectRepositoryHealth(shorter))).toBe(true);
    expect(formatRepositoryHealth(projectRepositoryHealth(shorter), healthNow)).toContain(
      "; turn checks counted only for the last 2d; 2/6 turns changed canon-named paths",
    );
    input.history!.activity.push(turn(4, 1, 1));
    expect(projectRepositoryHealth(input).measures.find).toMatchObject({
      status: "within_target",
      value: { turnCount: 4, selectedTurnCount: 2, pathMentionCount: 1 },
    });
  });

  describe("documents no other document links (ADR-1108)", () => {
    const ITEM = `pli_${"a".repeat(24)}`;
    const asked = { aloneCount: 2, route: "record" as const, batch: null, failure: null };
    const projected = (orphanCount: number, unlinked: HealthProjectionSources["unlinked"]) => {
      const input = sources();
      input.linkWeb = {
        observedAt: healthNow.toISOString(),
        brokenCount: 0,
        missingBacklinkCount: 0,
        orphanCount,
        truncatedCount: 0,
      };
      if (unlinked !== undefined) input.unlinked = unlinked;
      const projection = projectRepositoryHealth(input);
      expect(validHealthProjection(JSON.parse(JSON.stringify(projection)))).toBe(true);
      return projection;
    };

    it.each([
      [
        { ...asked, batch: { itemId: ITEM, count: 8 } },
        `no other document links 31 canonical documents (2 more stand alone for a stated reason); ${ITEM} holds 8, the others wait for the next batch.`,
      ],
      [asked, "; the owner's delegate gets up to 8 a day."],
      [
        { ...asked, route: "turn_end" as const },
        "; turns that change a file here are asked about up to 4 a day.",
      ],
      [{ ...asked, route: null }, "; nobody is asked yet."],
      [
        { ...asked, failure: "agent_registry_unreadable" },
        " (last look failed: agent_registry_unreadable).",
      ],
      [
        { unknown: "unlinked_backlog_content_invalid" },
        "links 33 canonical documents; who is asked is unknown (unlinked_backlog_content_invalid).",
      ],
      [undefined, "links 33 canonical documents; who is asked is unknown."],
    ])("is a gap that names who is asked: %j", (unlinked, line) => {
      const projection = projected(33, unlinked);
      expect(projection.measures.brokenLinks.status).toBe("gap");
      const text = formatRepositoryHealth(projection, healthNow);
      expect(text.replace(/ \[age [^\]]*\]/gu, "")).toContain(line);
      expect(text).not.toContain("broken links");
    });

    it("is none once each has a reason to stand alone", () => {
      expect(projected(2, asked).measures.brokenLinks.status).toBe("within_target");
    });

    it("refuses a stored value of another shape", () => {
      const projection = projected(2, asked) as unknown as {
        measures: { brokenLinks: { value: { unlinked: object } } };
      };
      projection.measures.brokenLinks.value.unlinked = { ...asked, route: "someone" };
      expect(validHealthProjection(projection)).toBe(false);
    });
  });

  it("says Find is partial, and why, when the record folders could not be read", () => {
    const input = sources();
    const web = {
      observedAt: healthNow.toISOString(),
      brokenCount: 2,
      missingBacklinkCount: 0,
      orphanCount: 0,
      truncatedCount: 0,
    };
    input.linkWeb = web;
    expect(projectRepositoryHealth(input).measures.find.reason).not.toBe(
      "knowledge_policy_unreadable",
    );
    input.linkWeb = { ...web, recordRootsUnread: "not a policy" };
    const projection = projectRepositoryHealth(input);
    expect(projection.measures.find).toMatchObject({
      coverage: "partial",
      reason: "knowledge_policy_unreadable",
      source: expect.arrayContaining([".lervo/knowledge/policy.yaml"]) as unknown,
    });
    expect(projection.measures.brokenLinks).toMatchObject({
      coverage: "complete",
      value: { count: 2 },
    });
    expect(validHealthProjection(projection)).toBe(true);
    expect(formatRepositoryHealth(projection, healthNow)).toContain(
      "find: knowledge_policy_unreadable",
    );
  });

  it("accepts the governance counts and rejects a stored projection with any of them invalid", () => {
    const input = sources();
    input.governance = {
      namedTurnCount: 6,
      noQueryTurnCount: 2,
      queryUnknownTurnCount: 1,
      governedTurnCount: 4,
      missedTurnCount: 3,
      missedUnknownTurnCount: 1,
      codePathsUnknownTurnCount: 1,
      untoldTurnCount: 2,
    };
    const projection = projectRepositoryHealth(input);
    expect(validHealthProjection(projection)).toBe(true);
    const find = projection.measures.find;
    for (const field of Object.keys(input.governance))
      for (const invalid of [-1, 1.5, "1"]) {
        const corrupt = structuredClone(projection);
        corrupt.measures.find = { ...find, value: { ...find.value!, [field]: invalid } };
        expect(validHealthProjection(corrupt), `${field}: ${String(invalid)}`).toBe(false);
      }
    for (const [countedSince, valid] of [
      ["2026-10-30T00:00:00.000Z", true],
      ["unknown", false],
    ] as const) {
      const dated = structuredClone(projection);
      dated.measures.find = { ...find, value: { ...find.value!, countedSince } };
      expect(validHealthProjection(dated), countedSince).toBe(valid);
    }
  });

  it("keeps whole stage history but only the recent turn window, so volume stays complete", () => {
    const now = new Date("2026-11-01T00:00:00Z");
    const stored = [
      event("repository.knowledge.stage.recorded", 1, "2026-09-01T00:00:00Z", {
        obligationId: "one",
        state: "attention_required",
      }),
      ...Array.from({ length: 12_000 }, (_, index) =>
        event("terminal.context.prepared", index + 2, "2026-10-01T00:00:00Z", {}),
      ),
      event("terminal.turn.observed", 12_002, "2026-10-31T00:00:00Z", {}),
    ];
    const history = readHealthEventHistory(
      {
        list: ({ afterSeq = 0, limit = 1000 } = {}) =>
          stored.filter((item) => item.seq > afterSeq).slice(0, limit),
      },
      now,
    );
    expect([history.stagesComplete, history.activityComplete]).toEqual([true, true]);
    expect(recordedConvergenceStops(history, now)).toEqual([
      { since: "2026-09-01T00:00:00Z", until: null, state: "attention_required", reason: null },
    ]);
    expect(history.activity.map((item) => item.type)).toEqual(["terminal.turn.observed"]);
  });

  it("measures Find and the longest stop from more recent turns than the stage bound", () => {
    // This repository on 2026-12-09: 24,841 turn events in eight days beside 1,722 stage records.
    const input = sources();
    const stored = [
      event("repository.knowledge.stage.recorded", 1, "2026-10-30T00:00:00Z", {
        obligationId: "one",
        state: "attention_required",
      }),
      ...Array.from({ length: 24_000 }, (_, index) =>
        event("terminal.turn.observed", index + 2, "2026-10-30T12:00:00Z", {
          selectedCount: 1,
          pathMentionCount: index % 2,
        }),
      ),
      event("repository.knowledge.stage.recorded", 24_002, "2026-10-31T00:00:00Z", {
        obligationId: "one",
        state: "current",
      }),
    ];
    input.history = folded(stored);
    expect([input.history.stagesComplete, input.history.activityComplete]).toEqual([true, true]);
    const health = projectRepositoryHealth(input);
    expect(health.measures.find).toMatchObject({
      status: "within_target",
      value: { turnCount: 24_000, selectedTurnCount: 24_000, pathMentionCount: 12_000 },
    });
    expect(health.measures.longestStop.value).toMatchObject({
      since: "2026-10-30T00:00:00Z",
      ageMilliseconds: 86_400_000,
    });
  });

  it("measures Find and the longest stop past more stage records than the old 10,000 bound", () => {
    // This host gains about 150 stage records a day; the old bound filled in about two months.
    const input = sources();
    const stage = (seq: number, at: number, obligationId: string, state: string) =>
      event("repository.knowledge.stage.recorded", seq, new Date(at).toISOString(), {
        obligationId,
        state,
      });
    const start = Date.parse("2026-10-26T00:00:00Z");
    const stored = [
      stage(1, Date.parse("2026-10-01T00:00:00Z"), "long", "attention_required"),
      stage(2, Date.parse("2026-10-25T00:00:00Z"), "long", "current"),
      ...Array.from({ length: 12_000 }, (_, index) =>
        stage(
          index + 3,
          start + index * 1_000,
          `o${index >> 1}`,
          index % 2 ? "current" : "waiting_review",
        ),
      ),
      ...[0, 1, 2].map((index) =>
        event("terminal.turn.observed", 12_003 + index, "2026-10-30T00:00:00Z", {
          selectedCount: 1,
          pathMentionCount: 1,
        }),
      ),
    ];
    input.history = folded(stored);
    expect([input.history.stagesComplete, input.history.activityComplete]).toEqual([true, true]);
    expect(input.history.stops.open.size).toBe(0);
    const health = projectRepositoryHealth(input);
    expect(health.measures.longestStop.value).toMatchObject({
      since: "2026-10-01T00:00:00.000Z",
      ageMilliseconds: 24 * 86_400_000,
    });
    expect(health.measures.find).toMatchObject({
      status: "within_target",
      value: { turnCount: 3, selectedTurnCount: 3, pathMentionCount: 3 },
    });
  });

  it("produces identical bytes for equal Mac and WSL source values without host paths or environment", () => {
    const mac = sources();
    mac.layout!.repositoryRoot = "/Users/owner/lervo";
    vi.stubEnv("HOSTNAME", "mac-owner");
    vi.stubEnv("WSL_DISTRO_NAME", "");
    const macBytes = JSON.stringify(projectRepositoryHealth(mac));
    const wsl = structuredClone(mac);
    wsl.layout!.repositoryRoot = "/mnt/c/repos/lervo";
    vi.stubEnv("HOSTNAME", "wsl-owner");
    vi.stubEnv("WSL_DISTRO_NAME", "Ubuntu");
    expect(macBytes).toBe(JSON.stringify(projectRepositoryHealth(wsl)));
    expect(macBytes).not.toMatch(/\/Users\/|\/mnt\/|darwin|win32|linux/u);
  });
});

describe("convergence on a host that does not own it", () => {
  const ownerPeer = (observedAt: Date, residentState: string) => ({
    hostHash: `sha256:${"7".repeat(64)}`,
    hostLabel: "wsl",
    observedAt: observedAt.toISOString(),
    delegationState: "active",
    delegationExpiresAt: null,
    policy: "active",
    ownerRole: "owner",
    residentState,
  });
  const nonOwner = (peerState: string, peerAgeMs: number): HealthProjectionSources => {
    const input = sources();
    // The local record still shows a stop from an earlier ownership.
    input.maintenance = {
      observedAt: healthNow.toISOString(),
      status: {
        ...input.maintenance!.status,
        state: "attention_required",
        reason: "knowledge_compile_policy_violation",
      },
    };
    input.resident = { ...input.resident!, state: "waiting", reason: "waiting_owner:wsl" };
    input.ownerRole = { role: "waiting_owner", holderLabel: "wsl" };
    input.continuity = {
      peers: [ownerPeer(new Date(healthNow.getTime() - peerAgeMs), peerState)],
    } as unknown as HealthProjectionSources["continuity"];
    return input;
  };

  it("reports the owner's healthy state instead of its own earlier stop", () => {
    expect(
      projectRepositoryHealth(nonOwner("running", 5 * 60_000)).measures.convergence,
    ).toMatchObject({
      status: "within_target",
      value: { state: "owner_elsewhere", owner: "resident on wsl", since: null },
    });
  });

  it("matches the lease holder by host hash when labels repeat, and never trusts a missing state", () => {
    const input = nonOwner("attention", 5 * 60_000);
    const former = {
      ...(input.continuity!.peers[0] as object),
      hostHash: `sha256:${"1".repeat(64)}`,
      residentState: "running",
    };
    input.continuity = {
      peers: [former, ...input.continuity!.peers],
    } as unknown as HealthProjectionSources["continuity"];
    input.ownerRole = {
      role: "waiting_owner",
      holderLabel: "wsl",
      holderHostHash: `sha256:${"7".repeat(64)}`,
    };
    expect(projectRepositoryHealth(input).measures.convergence).toMatchObject({
      status: "gap",
      value: { reason: "owner_resident_attention" },
    });
    expect(
      projectRepositoryHealth(nonOwner(null as unknown as string, 5 * 60_000)).measures.convergence,
    ).toMatchObject({ status: "unknown", reason: "owner_resident_state_unrecorded" });
    expect(
      projectRepositoryHealth(nonOwner("stopped", 5 * 60_000)).measures.convergence,
    ).toMatchObject({ status: "gap", value: { reason: "owner_resident_stopped" } });
  });

  it("reports a stopped owner as a gap and an old owner observation as unknown", () => {
    expect(
      projectRepositoryHealth(nonOwner("attention", 5 * 60_000)).measures.convergence,
    ).toMatchObject({
      status: "gap",
      value: { reason: "owner_resident_attention" },
    });
    expect(
      projectRepositoryHealth(nonOwner("running", 3 * 60 * 60_000)).measures.convergence,
    ).toMatchObject({
      status: "unknown",
      reason: "owner_observation_missing_or_stale",
    });
  });
});
