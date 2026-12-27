// `lervo terminal checkpoint`: completes a Claude session's checkpoint from its transcript
// (ADR-0726 decision 0). The `PreCompact` and `Stop` hooks start it detached through the installed
// CLI entry, so transcript parsing stays out of the hook runtime (ADR-0542). It prints nothing and
// exits 0 even when it has nothing to do, as a background helper.
import { parseArgs } from "node:util";

import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { enrichSessionCheckpoint } from "./session-checkpoint-capture.js";
import type { CliIo } from "./types.js";

const terminalCheckpointUsage =
  "  lervo terminal checkpoint --session <provider-session-id> --transcript <path>";

export async function runTerminalCheckpointCommand(args: string[], io: CliIo): Promise<number> {
  let values: { session?: string; transcript?: string };
  try {
    ({ values } = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: { session: { type: "string" }, transcript: { type: "string" } },
    }));
  } catch (error) {
    writeCommandError(io, error, { usage: terminalCheckpointUsage });
    return 1;
  }
  if (values.session === undefined || values.transcript === undefined) {
    writeCommandError(io, new CommandUsageError("Name the session and its transcript."), {
      usage: terminalCheckpointUsage,
    });
    return 1;
  }
  // A transcript outside the provider's boundary, or a session with no checkpoint, changes nothing.
  await enrichSessionCheckpoint({
    sessionId: values.session,
    transcriptPath: values.transcript,
  }).catch(() => null);
  return 0;
}
