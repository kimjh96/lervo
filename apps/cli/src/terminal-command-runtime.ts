// Each subcommand loads its own code when it runs (ADR-1102).
import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { terminalUsage } from "./terminal-command-usage.js";
import type { CliIo, CliServiceOverrides } from "./types.js";

export { terminalUsage } from "./terminal-command-usage.js";

type TerminalServices = Pick<CliServiceOverrides, "createTerminalStageObservation">;
type Subcommand = (args: string[], io: CliIo, services: TerminalServices) => Promise<number>;

const subcommands: Readonly<Record<string, Subcommand>> = {
  hook: async (args, io, services) => {
    const [{ runTerminalHookCommand }, { createTerminalStageObservation }] = await Promise.all([
      import("./terminal-hook-command.js"),
      import("./terminal-stage-observation.js"),
    ]);
    return runTerminalHookCommand(args, io, { createTerminalStageObservation, ...services });
  },
  declare: async (args, io) =>
    (await import("./terminal-declaration-command.js")).runTerminalDeclareCommand(args, io),
  checkpoint: async (args, io) =>
    (await import("./terminal-checkpoint-command.js")).runTerminalCheckpointCommand(args, io),
  coverage: async (args, io) =>
    (await import("./terminal-coverage-command.js")).runTerminalCoverageCommand(args, io),
  budget: async (args, io) =>
    (await import("./terminal-budget-command.js")).runTerminalBudgetCommand(args, io),
  "hook-times": async (args, io) =>
    (await import("./terminal-hook-times-command.js")).runTerminalHookTimesCommand(args, io),
  status: async (args, io) =>
    (await import("./terminal-status-command.js")).runTerminalStatusCommand(args, io),
};

export async function runTerminalCommand(
  args: string[],
  io: CliIo,
  services: TerminalServices,
): Promise<number> {
  const name = args[0];
  if (name === undefined || !Object.hasOwn(subcommands, name)) {
    writeCommandError(io, new CommandUsageError("Specify a supported terminal subcommand."), {
      usage: terminalUsage,
    });
    return 1;
  }
  return subcommands[name]!(args.slice(1), io, services);
}
