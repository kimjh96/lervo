// ADR-0846: when `lervo work done` ends work or gives a verdict on it, the role of the agent that did
// the work names its checks, and each is judged on the work's commit with its evidence. A check
// nothing could be read for is `unknown`, with why. The judgment changes no record: it is said with
// the move, and the role sources it was read from say it again on the next read. Nothing here asks
// GitHub (ADR-0700): `installed_app` is read from the installed runs recorded for the work
// (ADR-0851) and `tests` from the test runs recorded for it (ADR-0859); every other category has
// no reader yet, so its checks are `unknown` as unread.
import { readAgentRoleId } from "@lervo/agent-workforce";
import type { WorkLedger, WorkRecord } from "@lervo/repository-knowledge";
import {
  createRoleContractResolver,
  judgeRoleChecks,
  type RoleCheckJudgment,
  type RoleCheckReaders,
} from "@lervo/roles";
import type { RoleEvaluationCheck } from "@lervo/schemas";

import { installedAppReader, type InstalledRunReaderPorts } from "./work-installed-reader.js";
import { readInstalledRuns } from "./work-installed-runs.js";
import { testsReader, type TestRunReaderPorts } from "./work-tests-reader.js";
import { readTestRuns } from "./work-test-runs.js";
import { GitRunError, runGit } from "./workspace-base-git.js";

/** The categories Lervo reads evidence for on the work's commit (ADR-0846, ADR-0851, ADR-0859). */
function workRoleCheckReaders(
  subject: WorkRoleCheckSubject,
  ports: WorkRoleCheckPorts,
): RoleCheckReaders {
  return {
    installed_app: installedAppReader(subject, ports),
    tests: testsReader(subject, ports),
  };
}

/** Why no check of the worker's role was judged. */
export const WORK_ROLE_CHECK_REASONS = {
  /** The project's agents name no such agent. */
  agentUnknown: "role_check_agent_unknown",
  /** The project's agents, or the agent's role, could not be read. */
  roleUnreadable: "role_check_role_unreadable",
} as const;

/** The work whose checks are judged: who did it, its record, and the commit it names. */
export interface WorkRoleCheckSubject {
  readonly agentId: string;
  readonly itemId: string;
  readonly commit: string | null;
}

/** The checks of the worker's role, judged on the work's commit. */
export interface WorkRoleChecks extends WorkRoleCheckSubject {
  /** The role whose checks were judged; null when no role was read. */
  readonly roleId: string | null;
  /** Why no check was judged, when the role was not read. */
  readonly unread: { readonly reason: string; readonly detail: string | null } | null;
  readonly checks: readonly RoleCheckJudgment[];
}

/** What the judgment reads, replaceable in tests. */
export interface WorkRoleCheckPorts extends InstalledRunReaderPorts, TestRunReaderPorts {
  /** The agent's role, or null when the project's agents name no such agent. */
  roleOf(agentId: string): Promise<string | null>;
  checksOf(roleId: string): Promise<readonly RoleEvaluationCheck[]>;
}

/** The move that may judge checks: its action, and whether it wrote anything. */
export interface WorkRoleCheckMove {
  readonly action: string;
  readonly written: boolean;
}

/**
 * The work a record's checks are judged for: a review's reviewed work, else the record itself;
 * undefined for a review of work the ledger does not hold. Evidence recorded for a record is kept
 * for this work too, so a reviewer's run counts for the work it reviews.
 */
export function checkedWorkOf(ledger: WorkLedger, record: WorkRecord): WorkRecord | undefined {
  return record.reviews === null ? record : ledger.records.get(record.reviews);
}

/**
 * The work a move judges. Only a written `done` judges: any other move, and a `done` that wrote
 * nothing, judge none, since the record did not change. A `done` judges `checkedWorkOf` the record;
 * its commit is the one the move names, else the one the work's result names. A verdict on work the
 * ledger does not hold judges nothing.
 */
export function roleCheckSubject(
  ledger: WorkLedger,
  record: WorkRecord,
  move: WorkRoleCheckMove,
): WorkRoleCheckSubject | null {
  if (move.action !== "done" || !move.written) return null;
  const work = checkedWorkOf(ledger, record);
  if (work === undefined) return null;
  const commit = record.result?.commit ?? work.result?.commit ?? null;
  return { agentId: work.worker.agentId, itemId: work.itemId, commit };
}

export async function judgeWorkRoleChecks(
  subject: WorkRoleCheckSubject,
  ports: WorkRoleCheckPorts,
): Promise<WorkRoleChecks> {
  const unread = (reason: string, detail: string | null): WorkRoleChecks => ({
    ...subject,
    roleId: null,
    unread: { reason, detail },
    checks: [],
  });
  let roleId: string | null;
  let checks: readonly RoleEvaluationCheck[];
  try {
    roleId = await ports.roleOf(subject.agentId);
    if (roleId === null) return unread(WORK_ROLE_CHECK_REASONS.agentUnknown, null);
    checks = await ports.checksOf(roleId);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return unread(WORK_ROLE_CHECK_REASONS.roleUnreadable, detail);
  }
  const judged = await judgeRoleChecks(checks, workRoleCheckReaders(subject, ports));
  return { ...subject, roleId, unread: null, checks: judged };
}

/**
 * The ports of the repository at `root`: its agents, its role sources, the installed and test runs
 * recorded for its work, and its Git, where `merge-base --is-ancestor` exiting 1 means the revision
 * does not hold the commit, and any other failure, or a commit `rev-parse` cannot name, leaves the
 * check unreadable.
 */
export function workRoleCheckPorts(root: string): WorkRoleCheckPorts {
  const resolveRole = createRoleContractResolver(root);
  return {
    roleOf: (agentId) => readAgentRoleId(root, agentId, { readOnly: true }),
    checksOf: async (roleId) => (await resolveRole(roleId)).definition.evaluation.checks,
    installedRuns: (itemId) => readInstalledRuns(root, itemId),
    testRuns: (itemId) => readTestRuns(root, itemId),
    fullCommit: async (commit) =>
      (
        await runGit(root, ["rev-parse", "--verify", "--end-of-options", `${commit}^{commit}`])
      ).trim(),
    holds: (commit, revision) =>
      runGit(root, ["merge-base", "--is-ancestor", commit, revision]).then(
        () => true,
        (error: unknown) => {
          if (error instanceof GitRunError && error.code === 1) return false;
          throw error;
        },
      ),
  };
}
