// The session host's report that it ended a command of a hosted session because of the memory it
// took (`session.command_outgrew`, ADR-0956): kept for the session's agent, whose next tool call or
// prompt tells it why (terminal-outgrown-command.ts).
import { hostedLaunchRecordsPath, latestHostedLaunchOfSession } from "./hosted-launch-records.js";
import { providerSessionDigest } from "./hosted-session-events.js";
import { OutgrownCommands, type OutgrownCommand } from "./outgrown-commands.js";

/** Answers `session.command_outgrew` for the newest launch of `sessionId`. */
export async function recordOutgrownCommand(
  sessionId: string,
  command: Omit<OutgrownCommand, "reportedAt">,
  now: () => Date = () => new Date(),
): Promise<{ status: "recorded" | "unknown_session" }> {
  const record = await latestHostedLaunchOfSession(hostedLaunchRecordsPath(), sessionId);
  if (record === null) return { status: "unknown_session" };
  await new OutgrownCommands().keep(providerSessionDigest(record.provider, record.sessionId), {
    ...command,
    reportedAt: now().toISOString(),
  });
  return { status: "recorded" };
}
