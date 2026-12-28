import { openProjectStorage } from "@lervo/project-storage";

import {
  agentOrganizationUsage,
  runAgentOrganizationCommand,
} from "./agent-organization-command.js";
import { applicationUsage, runApplicationCommand } from "./application-command.js";
import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { doctorUsage, runDoctorCommand } from "./doctor-command.js";
import { capabilityUsage, runCapabilityCommand } from "./capability-command.js";
import { deliberateUsage, runDeliberateCommand } from "./deliberate-command.js";
import { inspectDoctorEnvironment } from "./doctor-environment.js";
import { inspectOperatingAttention } from "./operating-attention-inspection.js";
import { runInitCommand, initUsage } from "./init-command.js";
export { ensureStartupHostTerminalRuntime } from "./terminal-runtime.js";
export { runWithCheckoutLervoShared } from "./checkout-lervo-command.js";
import { executeManagedRun } from "./managed-run.js";
import {
  createAssignedManagedDeliberationExecutor,
  executeManagedDeliberation,
} from "./managed-deliberation.js";
import { environmentUsage, runEnvironmentCommand } from "./environment-command.js";
import { eventContractUsage, runEventContractCommand } from "./event-contract-command.js";
import { executeEnvironmentQuery } from "./environment-services.js";
import { migrateUsage } from "./knowledge-migration-usage.js";
import { runMigrateCommand } from "./migrate-command.js";
import { knowledgeUsage, runKnowledgeCommand } from "./knowledge-command.js";
import { roleUsage, runRoleCommand } from "./role-command.js";
import { researchUsage, runResearchCommand } from "./research-command.js";
import { projectUsage, runProjectCommand } from "./project-command.js";
import { repositoryUsage, runRepositoryCommand } from "./repository-command.js";
import { runManagedCommand, runUsage } from "./run-command.js";
import { runSearchCommand, searchUsage } from "./search-command.js";
import { runStateCommand, stateUsage } from "./state-command.js";
import { runTraceCommand, traceUsage } from "./trace-command.js";
import { runTerminalCommand, terminalUsage } from "./terminal-command.js";
import { createTerminalStageObservation } from "./terminal-stage-observation.js";
import type { CliIo, CliServiceOverrides, CliServices } from "./types.js";
import { groundProductionRequest } from "./semantic-grounding.js";
import { crossCheckDurableInstruction } from "./durable-instruction-cross-check.js";
import { askKnowledgeRuleScope } from "./knowledge-rule-scope-ask.js";
import { crossCheckPlan } from "./plan-cross-check.js";
import { runUpgradeCommand, upgradeUsage } from "./upgrade-command.js";
import { hostUsage, runHostCommand } from "./host-command.js";
import { runVersionCommand, versionUsage } from "./version-command.js";
import { planUsage, runPlanCommand } from "./plan-command.js";
import { runWorkCommand } from "./work-command.js";
import { workUsage } from "./work-command-arguments.js";
import { modelUsage, runModelCommand } from "./model-command.js";
import { runWorkstreamCommand, workstreamUsage } from "./workstream-command.js";
import { runWorkspaceCommand, workspaceUsage } from "./workspace-command.js";
import { runWorkforceCommand, workforceUsage } from "./workforce-command.js";

/** The complete usage text; the relation web reads its command catalog from it (ADR-0562). */
export const cliUsage = `Usage:
${versionUsage}
${initUsage}
${upgradeUsage}
${hostUsage}
${migrateUsage}
${knowledgeUsage}
${applicationUsage}
${runUsage}
${researchUsage}
${deliberateUsage}
${traceUsage}
${searchUsage}
${stateUsage}
${doctorUsage}
${capabilityUsage}
${environmentUsage}
${eventContractUsage}
${repositoryUsage}
${projectUsage}
${terminalUsage}
${workstreamUsage}
${planUsage}
${workUsage}
${modelUsage}
${workspaceUsage}
${workforceUsage}
${agentOrganizationUsage}
${roleUsage}
`;

const defaultServices: CliServices = {
  executeManagedRun,
  executeManagedDeliberation,
  executeAssignedManagedDeliberation: createAssignedManagedDeliberationExecutor(),
  openProjectStorage,
  inspectDoctorEnvironment,
  executeEnvironmentQuery,
  groundProductionRequest,
  crossCheckDurableInstruction,
  askKnowledgeRuleScope,
  crossCheckPlan,
  createTerminalStageObservation,
  inspectOperatingAttention,
};

export async function runCli(
  args: string[],
  io: CliIo,
  serviceOverrides: CliServiceOverrides = {},
): Promise<number> {
  const services = { ...defaultServices, ...serviceOverrides };
  const command = args[0];
  if (command === "--help" || command === "-h" || command === undefined) {
    io.stdout(cliUsage);
    return command === undefined ? 1 : 0;
  }
  if (command === "--version" || command === "-v") {
    return runVersionCommand(args.slice(1), io);
  }
  if (command === "init") return runInitCommand(args.slice(1), io);
  if (command === "upgrade") return runUpgradeCommand(args.slice(1), io, services);
  if (command === "host") return runHostCommand(args.slice(1), io);
  if (command === "migrate") return runMigrateCommand(args.slice(1), io, services);
  if (command === "knowledge") return runKnowledgeCommand(args.slice(1), io, services);
  if (command === "application") return runApplicationCommand(args.slice(1), io, services);
  if (command === "run") return runManagedCommand(args.slice(1), io, services);
  if (command === "deliberate") return runDeliberateCommand(args.slice(1), io, services);
  if (command === "trace") return runTraceCommand(args.slice(1), io, services);
  if (command === "search") return runSearchCommand(args.slice(1), io);
  if (command === "state") return runStateCommand(args.slice(1), io, services);
  if (command === "doctor") return runDoctorCommand(args.slice(1), io, services);
  if (command === "capability") return runCapabilityCommand(args.slice(1), io, services);
  if (command === "environment") return runEnvironmentCommand(args.slice(1), io, services);
  if (command === "event-contract") return runEventContractCommand(args.slice(1), io);
  if (command === "repository") return runRepositoryCommand(args.slice(1), io);
  if (command === "project") return runProjectCommand(args.slice(1), io);
  if (command === "terminal") return runTerminalCommand(args.slice(1), io, services);
  if (command === "workstream") return runWorkstreamCommand(args.slice(1), io);
  if (command === "plan") return runPlanCommand(args.slice(1), io);
  if (command === "work") return runWorkCommand(args.slice(1), io);
  if (command === "model") return runModelCommand(args.slice(1), io);
  if (command === "workspace") return runWorkspaceCommand(args.slice(1), io);
  if (command === "agent" || command === "assignment")
    return runWorkforceCommand(command, args.slice(1), io);
  if (command === "organization") return runAgentOrganizationCommand(args.slice(1), io);
  if (command === "role") return runRoleCommand(args.slice(1), io);
  if (command === "research") return runResearchCommand(args.slice(1), io);
  writeCommandError(io, new CommandUsageError(`Unknown command: ${command}`), { usage: cliUsage });
  return 1;
}

export { formatInitPlan } from "./init-command.js";
export { formatKnowledgeMigrationPlan } from "./knowledge-command.js";
export { createManagedRunExecutor, executeManagedRun } from "./managed-run.js";
export {
  createManagedDeliberationExecutor,
  executeManagedDeliberation,
} from "./managed-deliberation.js";
export { formatDeliberationOutcome } from "./deliberate-command.js";
export { formatRunOutcome } from "./run-command.js";
export { formatTracePageReport, formatTraceReport } from "./trace-command.js";
export { formatDoctorReport } from "./doctor-command.js";
export { formatEnvironmentObservation } from "./environment-command.js";
export { runRepositoryCommand } from "./repository-command.js";
export {
  DisabledTerminalStageObservation,
  TerminalStageObservation,
} from "./terminal-stage-observation.js";
export type { CliIo, CliServiceOverrides, CliServices } from "./types.js";
