import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import type { CliIo, CliServices } from "./types.js";
import { runKnowledgeMigration } from "./knowledge-migration-command.js";
import { migrateUsage } from "./knowledge-migration-usage.js";

export async function runMigrateCommand(
  args: string[],
  io: CliIo,
  services: Partial<Pick<CliServices, "crossCheckPlan">> = {},
): Promise<number> {
  if (args[0] === "knowledge") {
    return runKnowledgeMigration({ args: args.slice(1), io, mode: "migrate", services });
  }
  writeCommandError(io, new CommandUsageError("Specify a supported migration type."), {
    usage: migrateUsage,
  });
  return 1;
}
