// `lervo terminal hook-times [--day <YYYY-MM-DD>] [--json]`: one UTC day of whole hook times, as
// the host's context servers counted them (resident-context-socket.md#hook-times).
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { terminalHookRuntimeStorePath } from "@lervo/repository-knowledge";

import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { terminalUsage } from "./terminal-command-usage.js";
import { formatHookTimesReport, hookTimesReport } from "./terminal-hook-times-report.js";
import {
  readTerminalHookTimes,
  TERMINAL_HOOK_TIMES_DIRECTORY,
  utcDayOf,
} from "./terminal-hook-times-file.js";
import type { CliIo } from "./types.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

export async function runTerminalHookTimesCommand(
  args: string[],
  io: CliIo,
  now: () => number = Date.now,
  store: string = terminalHookRuntimeStorePath(),
): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: { day: { type: "string" }, json: { type: "boolean" } },
    });
  } catch (error) {
    writeCommandError(io, error, { usage: terminalUsage });
    return 1;
  }
  const day = parsed.values.day ?? utcDayOf(now());
  const start = Date.parse(`${day}T00:00:00Z`);
  if (!DAY.test(day) || Number.isNaN(start) || utcDayOf(start) !== day) {
    writeCommandError(io, new CommandUsageError("--day must be a UTC day, YYYY-MM-DD."), {
      usage: terminalUsage,
    });
    return 1;
  }
  const directory = resolve(store, TERMINAL_HOOK_TIMES_DIRECTORY);
  let read;
  try {
    read = await readTerminalHookTimes(directory, day);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown";
    io.stderr(`hook_times_unreadable: Lervo could not read ${directory} (${code}).\n`);
    return 1;
  }
  const report = hookTimesReport(day, read);
  io.stdout(
    parsed.values.json ? `${JSON.stringify(report, null, 2)}\n` : formatHookTimesReport(report),
  );
  return 0;
}
