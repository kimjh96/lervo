// `lervo agent memory`: names the action and loads its code alone (ADR-1102).
import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import type { CliIo } from "./types.js";

/** Runs one memory action; `args[0]` names it. */
export async function runAgentMemoryAction(args: string[], io: CliIo): Promise<number> {
  const action = args[0] ?? "";
  if (["show", "recall", "usage"].includes(action))
    return (await import("./agent-memory-read-command.js")).runAgentMemoryReadCommand(args, io);
  if (action === "record")
    return (await import("./agent-memory-command.js")).runAgentMemoryCommand(args, io);
  if (action === "report")
    return (await import("./agent-memory-report-command.js")).runAgentMemoryReportCommand(args, io);
  if (action === "promote" || action === "retire")
    return (await import("./agent-memory-promote-command.js")).runAgentMemoryPromoteCommand(
      args,
      io,
    );
  // A missing or unknown action names every memory action, not record's alone (pli_8398ad8b).
  const { agentMemoryActionsUsage } = await import("./agent-memory-usage.js");
  writeCommandError(
    io,
    new CommandUsageError(
      "Specify a memory action: record, show, recall, usage, report, promote, or retire.",
    ),
    { usage: agentMemoryActionsUsage },
  );
  return 1;
}
