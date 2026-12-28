// ADR-0851, ADR-0859: the work a recorded run is evidence for, and the role check it is evidence
// for, both resolved before anything runs. `work installed` records runs for `installed_app`
// checks and `work tested` for `tests` checks; each refuses with codes named for its own action.
import type { WorkLedger, WorkRecord } from "@lervo/repository-knowledge";
import type { RoleEvaluationCheck } from "@lervo/schemas";

import { CommandFailure } from "./command-error-output.js";
import { WorkUsageError } from "./work-command-arguments.js";
import { itemOf, type Context } from "./work-command-moves.js";
import { checkedWorkOf, type WorkRoleCheckPorts } from "./work-role-checks.js";

/** The action that records runs, and the category of the checks its runs are evidence for. */
export interface WorkRunAction {
  readonly action: "installed" | "tested";
  readonly category: RoleEvaluationCheck["category"];
  /** What the program after `--` is, as the refusal of an empty one says it. */
  readonly program: string;
}

export const TESTED_ACTION: WorkRunAction = {
  action: "tested",
  category: "tests",
  program: "the program",
};

/** A run needs a program to run. */
export function checkRunProgram(
  { action, program: what }: WorkRunAction,
  program: readonly string[],
): void {
  if (program.length === 0) throw new WorkUsageError(`${action} takes ${what} to run after --.`);
}

/**
 * The work whose checks the run is evidence for: the named record, else the work this turn is for,
 * taken as `checkedWorkOf` it, so a reviewer's run counts for the reviewed work.
 */
export function runItemOf(
  runAction: WorkRunAction,
  context: Context,
  ledger: WorkLedger,
  program: readonly string[],
): WorkRecord {
  checkRunProgram(runAction, program);
  const { action } = runAction;
  const itemId = itemOf(context, ledger);
  const record = ledger.records.get(itemId);
  const work = record === undefined ? undefined : checkedWorkOf(ledger, record);
  if (work === undefined)
    throw new CommandFailure(
      `work_${action}_item_unknown`,
      record === undefined
        ? `No work ${itemId} is recorded.`
        : `${itemId} reviews work ${record.reviews} that is not recorded.`,
    );
  return work;
}

/**
 * The check the run is evidence for: a check of the action's category in the worker's role, the one
 * that `work done` judges from the runs recorded under its ID. A run named for no such check would
 * be evidence for nothing, so nothing runs.
 */
export async function runCheckOf(
  { action, category }: WorkRunAction,
  work: WorkRecord,
  checkId: string,
  ports: Pick<WorkRoleCheckPorts, "roleOf" | "checksOf">,
): Promise<string> {
  const agentId = work.worker.agentId;
  let role: { readonly roleId: string; readonly named: readonly string[] } | null;
  try {
    const roleId = await ports.roleOf(agentId);
    role =
      roleId === null
        ? null
        : {
            roleId,
            named: (await ports.checksOf(roleId))
              .filter((check) => check.category === category)
              .map((check) => check.checkId),
          };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new CommandFailure(
      `work_${action}_role_unreadable`,
      `The role of ${agentId} did not read, so ${checkId} could not be found: ${detail}`,
    );
  }
  if (role === null)
    throw new CommandFailure(
      `work_${action}_check_unknown`,
      `The worker of ${work.itemId}, ${agentId}, is no agent of this project, so no role names ${checkId}.`,
    );
  const { roleId, named } = role;
  if (!named.includes(checkId))
    throw new CommandFailure(
      `work_${action}_check_unknown`,
      named.length === 0
        ? `Role ${roleId} of ${agentId} names no ${category} check, so a run of ${work.itemId} is evidence for none.`
        : `Role ${roleId} of ${agentId} names no ${category} check ${checkId}; it names ${named.join(", ")}.`,
    );
  return checkId;
}
