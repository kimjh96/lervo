// ADR-0851: the work an installed run is recorded for, and the `installed_app` check it is evidence
// for, resolved by `work-run-subject.ts` with the codes of `work installed`.
import type { WorkLedger, WorkRecord } from "@lervo/repository-knowledge";

import type { Context } from "./work-command-moves.js";
import type { WorkRoleCheckPorts } from "./work-role-checks.js";
import { runCheckOf, runItemOf, type WorkRunAction } from "./work-run-subject.js";

export const INSTALLED_ACTION: WorkRunAction = {
  action: "installed",
  category: "installed_app",
  program: "the lervo arguments",
};

export function installedItemOf(
  context: Context,
  ledger: WorkLedger,
  program: readonly string[],
): WorkRecord {
  return runItemOf(INSTALLED_ACTION, context, ledger, program);
}

export function installedCheckOf(
  work: WorkRecord,
  checkId: string,
  ports: Pick<WorkRoleCheckPorts, "roleOf" | "checksOf">,
): Promise<string> {
  return runCheckOf(INSTALLED_ACTION, work, checkId, ports);
}
