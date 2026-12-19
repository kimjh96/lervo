// ADR-0850: the reader of `installed_app` role checks. The work's commit is judged on the runs of an
// installed release recorded for the work: the latest run whose release holds the commit decides,
// passed when it exited 0 and failed otherwise. No commit, no recorded run, and no run of a release
// that holds the commit are each `unknown` with their own reason, never passed.
import type { RoleCheckReader, RoleCheckReading } from "@lervo/roles";

import type { InstalledRun, InstalledRuns } from "./work-installed-runs.js";

/** Why an `installed_app` check has its status. */
export const INSTALLED_RUN_REASONS = {
  /** The work names no commit to judge. */
  noCommit: "installed_run_no_commit",
  /** No run of an installed release was recorded for the work. */
  unrecorded: "installed_run_unrecorded",
  /** Runs were recorded, but none ran a release that holds the work's commit. */
  beforeCommit: "installed_run_before_commit",
  passed: "installed_run_passed",
  failed: "installed_run_failed",
} as const;

/** What the reader reads, replaceable in tests. */
export interface InstalledRunReaderPorts {
  installedRuns(itemId: string): Promise<InstalledRuns>;
  /** Whether `revision` holds `commit`; throws when Git cannot tell, such as an unknown commit. */
  holds(commit: string, revision: string): Promise<boolean>;
}

/** The work an `installed_app` check is judged for: its record and the commit it names. */
export interface InstalledRunSubject {
  readonly itemId: string;
  readonly commit: string | null;
}

const outcomeOf = (run: InstalledRun) =>
  run.exitCode === null ? `ended by ${run.signal ?? "a signal"}` : `exited ${run.exitCode}`;

/** What one run said, as evidence. */
export function installedRunEvidence(run: InstalledRun) {
  const command = run.command.length === 0 ? "" : ` ${run.command.join(" ")}`;
  return {
    ref: `installed-run:${run.itemId}@${run.at}`,
    said: `lervo${command} on ${run.tag} (${run.revision.slice(0, 12)}) ${outcomeOf(run)}`,
  };
}

/**
 * The reader for one piece of work. Every `installed_app` check of the role reads the same runs, so
 * they are read once.
 */
export function installedAppReader(
  subject: InstalledRunSubject,
  ports: InstalledRunReaderPorts,
): RoleCheckReader {
  let reading: Promise<RoleCheckReading> | null = null;
  return () => (reading ??= readInstalledApp(subject, ports));
}

async function readInstalledApp(
  { itemId, commit }: InstalledRunSubject,
  ports: InstalledRunReaderPorts,
): Promise<RoleCheckReading> {
  const unknown = (reason: string, detail?: string): RoleCheckReading => ({
    status: "unknown",
    reason,
    evidence: [],
    ...(detail === undefined ? {} : { detail }),
  });
  if (commit === null) return unknown(INSTALLED_RUN_REASONS.noCommit);
  const { runs, skipped } = await ports.installedRuns(itemId);
  const unread = skipped === 0 ? undefined : `${skipped} recorded line(s) did not read`;
  if (runs.length === 0) return unknown(INSTALLED_RUN_REASONS.unrecorded, unread);
  const held = new Map<string, boolean>();
  for (const run of [...runs].reverse()) {
    if (!held.has(run.revision)) held.set(run.revision, await ports.holds(commit, run.revision));
    if (!held.get(run.revision)) continue;
    return {
      status: run.exitCode === 0 ? "passed" : "failed",
      reason: run.exitCode === 0 ? INSTALLED_RUN_REASONS.passed : INSTALLED_RUN_REASONS.failed,
      evidence: [installedRunEvidence(run)],
      ...(unread === undefined ? {} : { detail: unread }),
    };
  }
  const tags = [...new Set(runs.map((run) => run.tag))].join(", ");
  const detail = `${runs.length} run(s) on ${tags}, none holding ${commit.slice(0, 12)}`;
  return unknown(
    INSTALLED_RUN_REASONS.beforeCommit,
    unread === undefined ? detail : `${detail}; ${unread}`,
  );
}
