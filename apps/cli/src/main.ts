// Every `lervo` command starts here, so this module loads the code of the command that runs and no
// other (ADR-1102). An import at the top is loaded by every command; the build refuses a start that
// grew past its bound.
import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import type { CliIo, CliServiceOverrides, CommandServices } from "./types.js";

export { runWithCheckoutLervoShared } from "./checkout-lervo-command.js";
export { ensureStartupHostTerminalRuntime } from "./terminal-runtime.js";
export type { CliServiceOverrides } from "./types.js";

const unknownCommandText = (name: string): string => `Unknown command: ${name}`;

type Command = (
  args: string[],
  io: CliIo,
  services: CommandServices & CliServiceOverrides,
) => Promise<number>;

/** Each service loads its code when a command first calls it. */
const defaultServices: CommandServices = {
  executeManagedRun: async (...input) =>
    (await import("./managed-run.js")).executeManagedRun(...input),
  executeManagedDeliberation: async (...input) =>
    (await import("./managed-deliberation.js")).executeManagedDeliberation(...input),
  executeAssignedManagedDeliberation: async (assignment) =>
    (await import("./managed-deliberation.js")).createAssignedManagedDeliberationExecutor()(
      assignment,
    ),
  openProjectStorage: async (root) =>
    (await import("@lervo/project-storage")).openProjectStorage(root),
  inspectDoctorEnvironment: async (input) =>
    (await import("./doctor-environment.js")).inspectDoctorEnvironment(input),
  executeEnvironmentQuery: async (input) =>
    (await import("./environment-services.js")).executeEnvironmentQuery(input),
  groundProductionRequest: async (...input) =>
    (await import("./semantic-grounding.js")).groundProductionRequest(...input),
  crossCheckDurableInstruction: async (...input) =>
    (await import("./durable-instruction-cross-check.js")).crossCheckDurableInstruction(...input),
  askKnowledgeRuleScope: (provider, readSelection) => async (request) =>
    (await import("./knowledge-rule-scope-ask.js")).askKnowledgeRuleScope(
      provider,
      readSelection,
    )(request),
  crossCheckPlan: async (...input) =>
    (await import("./plan-cross-check.js")).crossCheckPlan(...input),
  inspectOperatingAttention: async (...input) =>
    (await import("./operating-attention-inspection.js")).inspectOperatingAttention(...input),
};

const runWorkforce =
  (namespace: "agent" | "assignment"): Command =>
  async (args, io) =>
    (await import("./workforce-command.js")).runWorkforceCommand(namespace, args, io);

/** Every command by its first word. */
const commands: Readonly<Record<string, Command>> = {
  "--version": async (args, io) =>
    (await import("./version-command.js")).runVersionCommand(args, io),
  "-v": async (args, io) => (await import("./version-command.js")).runVersionCommand(args, io),
  init: async (args, io) => (await import("./init-command.js")).runInitCommand(args, io),
  upgrade: async (args, io, services) =>
    (await import("./upgrade-command.js")).runUpgradeCommand(args, io, services),
  host: async (args, io) => (await import("./host-command.js")).runHostCommand(args, io),
  migrate: async (args, io, services) =>
    (await import("./migrate-command.js")).runMigrateCommand(args, io, services),
  knowledge: async (args, io, services) =>
    (await import("./knowledge-command.js")).runKnowledgeCommand(args, io, services),
  application: async (args, io, services) =>
    (await import("./application-command.js")).runApplicationCommand(args, io, services),
  run: async (args, io, services) =>
    (await import("./run-command.js")).runManagedCommand(args, io, services),
  deliberate: async (args, io, services) =>
    (await import("./deliberate-command.js")).runDeliberateCommand(args, io, services),
  trace: async (args, io, services) =>
    (await import("./trace-command.js")).runTraceCommand(args, io, services),
  search: async (args, io) => (await import("./search-command.js")).runSearchCommand(args, io),
  state: async (args, io, services) =>
    (await import("./state-command.js")).runStateCommand(args, io, services),
  doctor: async (args, io, services) =>
    (await import("./doctor-command.js")).runDoctorCommand(args, io, services),
  capability: async (args, io, services) =>
    (await import("./capability-command.js")).runCapabilityCommand(args, io, services),
  environment: async (args, io, services) =>
    (await import("./environment-command.js")).runEnvironmentCommand(args, io, services),
  "event-contract": async (args, io) =>
    (await import("./event-contract-command.js")).runEventContractCommand(args, io),
  repository: async (args, io) =>
    (await import("./repository-command.js")).runRepositoryCommand(args, io),
  project: async (args, io) => (await import("./project-command.js")).runProjectCommand(args, io),
  terminal: async (args, io, services) => {
    const [{ runTerminalCommand }, { createTerminalStageObservation }] = await Promise.all([
      import("./terminal-command.js"),
      import("./terminal-stage-observation.js"),
    ]);
    return runTerminalCommand(args, io, { createTerminalStageObservation, ...services });
  },
  workstream: async (args, io) =>
    (await import("./workstream-command.js")).runWorkstreamCommand(args, io),
  plan: async (args, io) => (await import("./plan-command.js")).runPlanCommand(args, io),
  work: async (args, io) => (await import("./work-command.js")).runWorkCommand(args, io),
  model: async (args, io) => (await import("./model-command.js")).runModelCommand(args, io),
  workspace: async (args, io) =>
    (await import("./workspace-command.js")).runWorkspaceCommand(args, io),
  // An agent reads its memory at the start of its work, so that needs no other agent command's code.
  agent: async (args, io, services) =>
    args[0] === "memory"
      ? (await import("./agent-memory-actions.js")).runAgentMemoryAction(args.slice(1), io)
      : runWorkforce("agent")(args, io, services),
  assignment: runWorkforce("assignment"),
  organization: async (args, io) =>
    (await import("./agent-organization-command.js")).runAgentOrganizationCommand(args, io),
  role: async (args, io) => (await import("./role-command.js")).runRoleCommand(args, io),
  research: async (args, io) =>
    (await import("./research-command.js")).runResearchCommand(args, io),
};

export async function runCli(
  args: string[],
  io: CliIo,
  serviceOverrides: CliServiceOverrides = {},
): Promise<number> {
  const name = args[0];
  if (name === "--help" || name === "-h" || name === undefined) {
    io.stdout((await import("./cli-usage.js")).cliUsage);
    return name === undefined ? 1 : 0;
  }
  if (!Object.hasOwn(commands, name)) {
    const { cliUsage } = await import("./cli-usage.js");
    writeCommandError(io, new CommandUsageError(unknownCommandText(name)), { usage: cliUsage });
    return 1;
  }
  return commands[name]!(args.slice(1), io, { ...defaultServices, ...serviceOverrides });
}
