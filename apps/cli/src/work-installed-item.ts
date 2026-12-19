// ADR-0850: the work an installed run is recorded for, and the role check it is evidence for, both
// resolved before anything runs.
import type { WorkLedger, WorkRecord } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import { WorkUsageError } from "./work-command-arguments.js";
import { itemOf, type Context } from "./work-command-moves.js";
import { checkedWorkOf, type WorkRoleCheckPorts } from "./work-role-checks.js";

/**
 * The work whose `installed_app` checks the run is evidence for: the named record, else the work
 * this turn is for, taken as `checkedWorkOf` it, so a reviewer's run counts for the reviewed work.
 */
export function installedItemOf(
  context: Context,
  ledger: WorkLedger,
  program: readonly string[],
): WorkRecord {
  if (program.length === 0)
    throw new WorkUsageError("installed takes the lervo arguments to run after --.");
  const itemId = itemOf(context, ledger);
  const record = ledger.records.get(itemId);
  const work = record === undefined ? undefined : checkedWorkOf(ledger, record);
  if (work === undefined)
    throw new CommandFailure(
      "work_installed_item_unknown",
      record === undefined
        ? `No work ${itemId} is recorded.`
        : `${itemId} reviews work ${record.reviews} that is not recorded.`,
    );
  return work;
}

/**
 * The check the run is evidence for: an `installed_app` check of the worker's role, the one that
 * `work done` judges from the runs recorded under its ID. A run named for no such check would be
 * evidence for nothing, so nothing runs.
 */
export async function installedCheckOf(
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
              .filter(({ category }) => category === "installed_app")
              .map((check) => check.checkId),
          };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new CommandFailure(
      "work_installed_role_unreadable",
      `The role of ${agentId} did not read, so ${checkId} could not be found: ${detail}`,
    );
  }
  if (role === null)
    throw new CommandFailure(
      "work_installed_check_unknown",
      `The worker of ${work.itemId}, ${agentId}, is no agent of this project, so no role names ${checkId}.`,
    );
  const { roleId, named } = role;
  if (!named.includes(checkId))
    throw new CommandFailure(
      "work_installed_check_unknown",
      named.length === 0
        ? `Role ${roleId} of ${agentId} names no installed_app check, so a run of ${work.itemId} is evidence for none.`
        : `Role ${roleId} of ${agentId} names no installed_app check ${checkId}; it names ${named.join(", ")}.`,
    );
  return checkId;
}
