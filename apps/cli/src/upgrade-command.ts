import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { withRepositoryKnowledgeScanReuse } from "@lervo/repository-knowledge";

import { CommandFailure, writeCommandError } from "./command-error-output.js";
import { foregroundKnowledgeMaterializationSettlement } from "./knowledge-materialization-wait.js";
import { hasRemovedOption, REMOVED_UPGRADE_APPROVAL } from "./removed-approval-options.js";
import type { CliIo, CliServices } from "./types.js";
import { recoverLeftActivation } from "./event-writer-lock.js";
import { upgradeActorFrom } from "./upgrade-actor.js";
import { applyRepositoryUpgrade } from "./upgrade-apply.js";
import { formatUpgradePlan, formatUpgradeReceipt } from "./upgrade-format.js";
import {
  createRepositoryUpgradePlan,
  knowledgeStageRefusedByMarker,
  type RepositoryUpgradePlan,
} from "./upgrade-plan.js";
import { upgradeHost } from "./upgrade-host.js";
import { UpgradeStageClock } from "./upgrade-stage-timing.js";
import { withKnowledgeResidentExclusion } from "./upgrade-resident-exclusion.js";
import { withCliResidents, withCliResidentText } from "./upgrade-cli-residents.js";

export type { RepositoryUpgradePlan } from "./upgrade-plan.js";

export const upgradeUsage =
  "  lervo upgrade [--root <path>] [--apply] [--knowledge-store] [--json]";

function assertApplicableUpgrade(current: RepositoryUpgradePlan): void {
  if (current.status === "blocked" && current.applicableStages.length === 0)
    throw new Error(
      "The current repository upgrade plan is blocked and has no independent stage to apply.",
    );
}

type UpgradeCommandServices = Pick<
  CliServices,
  "knowledgeMaterializationWait" | "knowledgeCycleAdmission" | "upgradeHost" | "observeCliResidents"
> &
  Partial<Pick<CliServices, "crossCheckPlan">>;

/**
 * ADR-0582: every plan, inspection, and lint of one command reuses one repository scan while its
 * fingerprint holds, and scans again after any change to what it read.
 */
export function runUpgradeCommand(
  args: string[],
  io: CliIo,
  services: UpgradeCommandServices = {},
): Promise<number> {
  return withRepositoryKnowledgeScanReuse(() => runRepositoryUpgradeCommand(args, io, services));
}

/**
 * ADR-0591: the host follower runs from the previous release's package while it upgrades
 * repositories with the CLI it just installed, so a 0.26.x follower still sends
 * `upgrade --apply --approval <plan-id>`. `--apply` already plans again and applies in one
 * window, so the echoed plan ID adds nothing and is dropped there. Without `--apply` it stays
 * removed.
 */
function withoutFollowerApproval(args: readonly string[]): string[] {
  if (!args.includes("--apply")) return [...args];
  const kept: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg.startsWith("--approval=")) continue;
    if (arg === "--approval" && index + 1 < args.length && !args[index + 1]!.startsWith("--")) {
      index += 1;
      continue;
    }
    kept.push(arg);
  }
  return kept;
}

/**
 * `lervo upgrade` prints the plan; `--apply` plans again inside the exclusive window and applies
 * that plan (ADR-0487, ADR-0561). No stage waits for an owner approval: each stage plans again and
 * compares before it writes, so the stale-plan guard is internal instead of an echoed plan ID.
 */
async function runRepositoryUpgradeCommand(
  args: string[],
  io: CliIo,
  services: UpgradeCommandServices,
): Promise<number> {
  const json = args.includes("--json");
  const accepted = withoutFollowerApproval(args);
  if (hasRemovedOption(accepted, "approval", "approve-role-binding")) {
    writeCommandError(io, new CommandFailure("upgrade_option_removed", REMOVED_UPGRADE_APPROVAL), {
      json,
    });
    if (!json) io.stderr(`${upgradeUsage}\n`);
    return 1;
  }
  let values: {
    root?: string;
    apply?: boolean;
    safe?: boolean;
    json?: boolean;
    help?: boolean;
    "knowledge-store"?: boolean;
  };
  try {
    values = parseArgs({
      args: accepted,
      strict: true,
      allowPositionals: false,
      options: {
        root: { type: "string" },
        apply: { type: "boolean" },
        // ADR-0487's one-window apply is now what --apply does; --safe stays accepted.
        safe: { type: "boolean" },
        json: { type: "boolean" },
        // ADR-0687 rollout step 5: Sena moves one repository at a time, so the step runs only here.
        "knowledge-store": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    }).values;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeCommandError(io, new CommandFailure("upgrade_arguments_invalid", message), { json });
    if (!json) io.stderr(`${upgradeUsage}\n`);
    return 1;
  }
  if (values.help) {
    io.stdout(`${upgradeUsage}\n`);
    return 0;
  }
  if (values.safe === true && values.apply !== true) {
    writeCommandError(
      io,
      new CommandFailure("upgrade_arguments_invalid", "--safe must be used with --apply."),
      { json },
    );
    if (!json) io.stderr(`${upgradeUsage}\n`);
    return 1;
  }
  const root = resolve(io.cwd, values.root ?? ".");
  try {
    const materialization = foregroundKnowledgeMaterializationSettlement({
      repositoryRoot: root,
      io,
      timing: services.knowledgeMaterializationWait,
    });
    const host = upgradeHost(services.upgradeHost);
    const actor = upgradeActorFrom(process.env);
    const plan = () =>
      materialization.run(
        () =>
          createRepositoryUpgradePlan(root, host, {
            knowledgeStore: values["knowledge-store"] === true,
            actor,
          }),
        knowledgeStageRefusedByMarker,
      );
    if (!values.apply) {
      const initial = await withCliResidents(await plan(), services.observeCliResidents);
      io.stdout(
        values.json
          ? `${JSON.stringify(initial, null, 2)}\n`
          : withCliResidentText(formatUpgradePlan(initial), initial.cliResidents),
      );
      return initial.status === "blocked" ? 1 : 0;
    }
    // An activation that was cut off keeps the repository's storage closed, so it is settled first;
    // one that cannot be is the plan's blocker.
    await recoverLeftActivation(root).catch(() => undefined);
    // The plan is created under the exclusion, so no resident change can land between planning
    // and the last applied stage, and a busy repository cannot move it in between.
    const requestedAt = Date.now();
    let admittedAt = requestedAt;
    const applied = await withKnowledgeResidentExclusion(
      { repositoryRoot: root, io, options: services.knowledgeCycleAdmission },
      async (exclusion) => {
        admittedAt = Date.now();
        const clock = new UpgradeStageClock();
        const current = await plan();
        assertApplicableUpgrade(current);
        clock.lap("plan");
        return applyRepositoryUpgrade(
          current,
          materialization,
          host,
          exclusion,
          clock,
          services.crossCheckPlan === undefined ? {} : { crossCheckPlan: services.crossCheckPlan },
          actor,
        );
      },
    );
    const receipt = await withCliResidents(
      {
        ...applied,
        timing: { admissionWaitMs: admittedAt - requestedAt, applyMs: Date.now() - admittedAt },
      },
      services.observeCliResidents,
    );
    io.stdout(
      values.json
        ? `${JSON.stringify(receipt, null, 2)}\n`
        : withCliResidentText(formatUpgradeReceipt(receipt), receipt.cliResidents),
    );
    return receipt.status === "blocked" ? 1 : 0;
  } catch (error) {
    writeCommandError(io, error, {
      json: values.json === true,
      prefix: `Repository upgrade failed${
        error !== null &&
        typeof error === "object" &&
        "code" in error &&
        typeof error.code === "string"
          ? ` (${error.code})`
          : ""
      }: `,
    });
    return 1;
  }
}
