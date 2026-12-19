// ADR-0846: when `lervo work done` ends work or gives a verdict on it, the role of the agent that did
// the work names its checks, and each is judged on the work's commit with its evidence. A check
// nothing could be read for is `unknown`, with why. The judgment changes no record: it is said with
// the move, and the role sources and CI it was read from say it again on the next read.
import { readAgentRoleId } from "@lervo/agent-workforce";
import type { WorkLedger, WorkRecord } from "@lervo/repository-knowledge";
import { ghCommitCheckRuns } from "@lervo/repository-knowledge-runtime";
import {
  createRoleContractResolver,
  judgeRoleChecks,
  readingOfCheckRuns,
  ROLE_CHECK_REASONS,
  type CommitCheckRun,
  type RoleCheckJudgment,
  type RoleCheckReading,
} from "@lervo/roles";
import type { RoleEvaluationCheck } from "@lervo/schemas";

/** How long `work done` waits for GitHub to name a commit's check runs before they are unknown. */
const ROLE_CHECK_CI_READ_MS = 5_000;

/** Why no check of the worker's role was judged. */
export const WORK_ROLE_CHECK_REASONS = {
  /** The project's agents name no such agent. */
  agentUnknown: "role_check_agent_unknown",
  /** The project's agents, or the agent's role, could not be read. */
  roleUnreadable: "role_check_role_unreadable",
} as const;

/** The work whose checks are judged: who did it, and the commit it names. */
export interface WorkRoleCheckSubject {
  readonly agentId: string;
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
export interface WorkRoleCheckPorts {
  /** The agent's role, or null when the project's agents name no such agent. */
  roleOf(agentId: string): Promise<string | null>;
  checksOf(roleId: string): Promise<readonly RoleEvaluationCheck[]>;
  checkRuns(commit: string): Promise<CommitCheckRun[]>;
}

/**
 * The work a `done` judges: a verdict's reviewed work, else the record itself. Its commit is the one
 * the move names, else the one the work's result names. A verdict on work the ledger does not hold
 * judges nothing.
 */
export function roleCheckSubject(
  ledger: WorkLedger,
  record: WorkRecord,
): WorkRoleCheckSubject | null {
  const work = record.reviews === null ? record : ledger.records.get(record.reviews);
  if (work === undefined) return null;
  const commit = record.result?.commit ?? work.result?.commit ?? null;
  return { agentId: work.worker.agentId, commit };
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
  const { commit } = subject;
  const noCommit: RoleCheckReading = {
    status: "unknown",
    reason: ROLE_CHECK_REASONS.noCommit,
    evidence: [],
  };
  const judged = await judgeRoleChecks(checks, {
    tests: async () =>
      commit === null ? noCommit : readingOfCheckRuns(await ports.checkRuns(commit)),
  });
  return { ...subject, roleId, unread: null, checks: judged };
}

/** The ports of the repository at `root`: its agents, its role sources, and GitHub through `gh`. */
export function workRoleCheckPorts(root: string): WorkRoleCheckPorts {
  const resolveRole = createRoleContractResolver(root);
  return {
    roleOf: (agentId) => readAgentRoleId(root, agentId, { readOnly: true }),
    checksOf: async (roleId) => (await resolveRole(roleId)).definition.evaluation.checks,
    checkRuns: ghCommitCheckRuns(root, ROLE_CHECK_CI_READ_MS),
  };
}
