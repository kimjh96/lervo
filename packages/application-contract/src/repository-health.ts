/** Read-only Know/Find projection. Unknown is never an observed zero. */
export interface RepositoryHealthMeasureV1<T> {
  value: T | null;
  observedAt: string | null;
  source: string[];
  coverage: "complete" | "partial" | "unknown";
  status: "within_target" | "gap" | "unknown";
  reason: string | null;
  validUntil: string | null;
}

export interface RepositoryHealthAttentionV1 {
  itemId: string;
  kind: string;
  actor: string;
  requiresUserAction: boolean;
  consequence: string | null;
  recommendation: string;
  inspectCommand: string;
  waitingSince: string | null;
  ageMilliseconds: number | null;
}

/** One source of Lervo debt with its count, oldest age, and most frequent reason. */
export interface RepositoryHealthLervoDebtSourceV1 {
  source: string;
  count: number;
  oldestSince: string | null;
  reason: string;
}

/** ADR-0562 document lifecycle counts; `suspect` splits by what settles each suspect. */
export interface RepositoryHealthDocumentLifecycleV1 {
  current: number;
  refreshed: number;
  partiallySuperseded: number;
  superseded: number;
  archived: number;
  retired: number;
  suspect: { provider: number; mechanical: number; cadence: number; unknown: number };
  cadence: { perDay: number; periodDays: number; unassessed: number; remainingDays: number };
}

/**
 * Why health was not refreshed, which only a reader that finds it old or missing says (ADR-1126).
 * `failed`: the last refresh failed, with its code. `unfinished`: one asked for has not ended.
 * `slow`: the last one ended well, but so late that the health it wrote was old soon after.
 * `not_asked`: the last one ended and none was asked for since. `unrecorded`: no record says.
 * `resident_unread`: whether a resident runs could not be read, with the code of that failure, so
 * no record is believed.
 */
export interface RepositoryHealthRefreshV1 {
  state:
    | "resident_not_running"
    | "resident_unread"
    | "failed"
    | "unfinished"
    | "slow"
    | "not_asked"
    | "unrecorded";
  /** The failure's own code, or the fixed code of the state. */
  code: string;
  /** When it failed, or when the refresh was asked for. */
  since: string | null;
  /** How long after it was asked for a `slow` refresh ended; null in every other state. */
  tookMilliseconds: number | null;
}

/**
 * Where the canonical documents no other document links stand: how many stand alone for a stated
 * reason, and who is asked about the others. `unknown` names why that could not be told.
 */
export type RepositoryHealthUnlinkedV1 =
  | {
      aloneCount: number;
      /** A record, the next turn that changes a file, or nobody yet. */
      route: "record" | "turn_end" | null;
      batch: { itemId: string; count: number } | null;
      /** The code of the last look that could not finish. */
      failure: string | null;
    }
  | { unknown: string };

export interface RepositoryHealthProjectionV1 {
  schemaVersion: 1;
  kind: "repository_health.projection";
  observedAt: string;
  repositoryRevision: string;
  /**
   * Additive: linked worktrees that still hold a self-contained hook, with at most sixteen of their
   * absolute paths. Absent when none is known; the attention report tells unknown from none.
   */
  outdatedWorktreeHooks?: { count: number; paths: string[] };
  /** Never in the published file: the reader adds it when the projection is old or missing. */
  refresh?: RepositoryHealthRefreshV1;
  measures: {
    convergence: RepositoryHealthMeasureV1<{
      state: string;
      reason: string | null;
      since: string | null;
      owner: string;
      recovery: string;
      /**
       * ADR-0921: the end of what the failed verification command printed on each stream. Empty when
       * it printed nothing; null when it could not be read. Absent when no such command stopped it.
       */
      failureOutput?: { stderr: string | null; stdout: string | null };
      residentState: string | null;
    }>;
    longestStop: RepositoryHealthMeasureV1<{
      since: string | null;
      ageMilliseconds: number | null;
      reportedAt: string | null;
      unreportedMilliseconds: number | null;
    }>;
    freshness: RepositoryHealthMeasureV1<{
      /** ADR-0887: living documents the freshness stage holds as findings; equals `cycleStale`. */
      stale: number | null;
      /**
       * Additive (ADR-0887): documents, records included, whose last verification no longer covers
       * HEAD or whose review interval elapsed. It counts verification due, never stale documents.
       */
      verificationDue?: number | null;
      evaluated: number | null;
      unevaluated: number | null;
      unknown: number | null;
      evaluationObservedAt: string | null;
      evaluationValidUntil: string | null;
      cycleObservedAt: string | null;
      cycleValidUntil: string | null;
      cycleStale: number | null;
      safety: number | null;
      firstSafetyPath: string | null;
      /** Candidates Lervo holds; the name predates ADR-0561, and none waits for the owner. */
      awaitingReview: number | null;
      refreshed: number | null;
      blocked: boolean | null;
      /**
       * Additive (ADR-0562): document lifecycle counts from the current-HEAD evaluation, absent
       * from older projections and null when the evaluation is missing, stale, or not lifecycle.
       */
      lifecycle?: RepositoryHealthDocumentLifecycleV1 | null;
      /** Additive (ADR-0561): stale documents Lervo holds as its own debt, oldest first. */
      debt?: Array<{
        path: string;
        reason: string;
        since: string;
        ageMilliseconds: number | null;
      }> | null;
      /**
       * Additive (ADR-0716): the suspicion queue behind the last cycle, null when the cycle did
       * not observe it. `stalledMilliseconds` is how long the stage has not run while findings
       * remain, once that passes six hours, else null. `lastUncheckedAt` is when the newest
       * unchecked change was missed, null when none is kept and absent from an older cycle.
       * `residentUnchecked` is how many unchecked changes are ranges of the resident, the last
       * check there is; absent from an older cycle. `droppedResident` is how many ranges of the
       * resident were dropped for capacity, null when changes were dropped and it is unknown
       * whose; absent when none was. `unchecked` and `residentUnchecked` are null when the store
       * that keeps those changes could not be read, and `dropped` when the suspicion sets could not.
       */
      suspicionQueue?: {
        findings: number;
        unchecked: number | null;
        lastUncheckedAt?: string | null;
        residentUnchecked?: number | null;
        droppedResident?: number | null;
        dropped: number | null;
        resident: string | null;
        stalledMilliseconds: number | null;
      } | null;
    }>;
    /**
     * ADR-0561: every change Lervo holds as its own debt, across attention sources, parked
     * knowledge sources, and Node supervision and workstream replication. None waits for the
     * owner. Credentials Lervo cannot create are reported as notices beside it.
     */
    lervoDebt: RepositoryHealthMeasureV1<{
      count: number;
      oldestSince: string | null;
      oldestAgeMilliseconds: number | null;
      /** The most frequent reason code, ties broken by the oldest. */
      topReason: string | null;
      sources: RepositoryHealthLervoDebtSourceV1[];
      /** Missing credentials Lervo reports and works around; never an approval. */
      credentials: RepositoryHealthAttentionV1[];
    }>;
    deferred: RepositoryHealthMeasureV1<{
      count: number;
      items: Array<{ path: string; since: string | null; ageMilliseconds: number | null }>;
      omitted: number;
    }>;
    brokenLinks: RepositoryHealthMeasureV1<{
      count: number;
      /** ADR-0551 link web; absent on projections written before it. */
      missingBacklinkCount?: number;
      orphanCount?: number;
      /** ADR-1108: who is asked about the unlinked documents; absent before it. */
      unlinked?: RepositoryHealthUnlinkedV1;
    }>;
    find: RepositoryHealthMeasureV1<{
      windowStart: string;
      lastInjectedAt: string | null;
      referencedCount: number;
      terminalPreparedCount: number;
      /** ADR-0550 terminal turn evidence; absent on projections written before it. */
      turnCount?: number;
      selectedTurnCount?: number;
      pathMentionCount?: number;
      /** Turns whose last message was unavailable, so `pathMentionCount` leaves them out. */
      pathMentionUnknownTurnCount?: number;
      /**
       * ADR-0852 section 5 seven-day turns that changed a path canon names, those that ran no
       * query, and those whose query runs are unknown.
       */
      namedTurnCount?: number;
      noQueryTurnCount?: number;
      queryUnknownTurnCount?: number;
      /**
       * Turns whose changes the canon they selected governs and whose reads were observed, those
       * that missed it, and those whose reads are unknown.
       */
      governedTurnCount?: number;
      missedTurnCount?: number;
      missedUnknownTurnCount?: number;
      /**
       * ADR-0862 code paths the seven-day turns changed, summed per turn, and those a canonical
       * document names; absent when no recorded turn counted them, never zero.
       */
      codePathCount?: number;
      namedPathCount?: number;
      /**
       * ADR-1023 seven-day turns whose code paths could not be judged, because the layout or the
       * knowledge policy of a checkout could not be read; absent when there is none.
       */
      codePathsUnknownTurnCount?: number;
      /**
       * Seven-day turns with a checkout whose changes could not be told, so no count above holds
       * them; absent when there is none.
       */
      untoldTurnCount?: number;
      /**
       * When the counts from `namedTurnCount` to `untoldTurnCount` began; present only when that is
       * less than seven days ago, so they cover a shorter period than `windowStart` says.
       */
      countedSince?: string;
      /** ADR-0550 last replay over past changes, or null when none is recorded. */
      replay?: {
        observedAt: string;
        caseCount: number;
        recall: number | null;
        precision: number | null;
      } | null;
    }>;
  };
}
