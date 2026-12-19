// ADR-0846: a role's checks judged on one piece of work. The category of a check decides which
// reader reads its evidence; a check no reader reads, a reader that fails, and a reading that claims
// a status without evidence are each `unknown` with their own reason, never passed.
import type { RoleEvaluationCategory, RoleEvaluationCheck } from "@lervo/schemas";

export type RoleCheckStatus = "passed" | "failed" | "unknown";

/** One piece of evidence a check was judged on: where it is, and what it said. */
export interface RoleCheckEvidence {
  readonly ref: string;
  readonly said: string;
}

/** Why a check has its status, as a stable code. */
export const ROLE_CHECK_REASONS = {
  /** No reader reads evidence of the check's category yet. */
  unread: "role_check_unread",
  /** The reader failed; `detail` says how. */
  unreadable: "role_check_unreadable",
  /** The reader claimed passed or failed and named no evidence. */
  withoutEvidence: "role_check_without_evidence",
  /** The work names no commit to judge. */
  noCommit: "role_check_no_commit",
} as const;

/** What one reader found for one check. */
export interface RoleCheckReading {
  readonly status: RoleCheckStatus;
  readonly reason: string;
  readonly evidence: readonly RoleCheckEvidence[];
  readonly detail?: string;
}

/** One check of the role and what was found for it. */
export interface RoleCheckJudgment extends RoleCheckReading {
  readonly checkId: string;
  readonly category: RoleEvaluationCategory;
  readonly method: RoleEvaluationCheck["method"];
  readonly requirement: string;
}

/** Reads the evidence of one check. */
export type RoleCheckReader = (check: RoleEvaluationCheck) => Promise<RoleCheckReading>;

/** The reader of each category Lervo reads evidence for; the other categories stay unread. */
export type RoleCheckReaders = Partial<Readonly<Record<RoleEvaluationCategory, RoleCheckReader>>>;

const UNREAD: RoleCheckReading = {
  status: "unknown",
  reason: ROLE_CHECK_REASONS.unread,
  evidence: [],
};

/** Judges each check in the role's order; readers run side by side. */
export function judgeRoleChecks(
  checks: readonly RoleEvaluationCheck[],
  readers: RoleCheckReaders,
): Promise<RoleCheckJudgment[]> {
  return Promise.all(
    checks.map(async (check) => {
      const { checkId, category, method, requirement } = check;
      return { checkId, category, method, requirement, ...(await readingOf(check, readers)) };
    }),
  );
}

async function readingOf(
  check: RoleEvaluationCheck,
  readers: RoleCheckReaders,
): Promise<RoleCheckReading> {
  const reader = readers[check.category];
  if (reader === undefined) return UNREAD;
  let reading: RoleCheckReading;
  try {
    reading = await reader(check);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { status: "unknown", reason: ROLE_CHECK_REASONS.unreadable, evidence: [], detail };
  }
  // Evidence comes before claims: a status the reader names nothing for is not known.
  if (reading.status !== "unknown" && reading.evidence.length === 0)
    return { status: "unknown", reason: ROLE_CHECK_REASONS.withoutEvidence, evidence: [] };
  return reading;
}
