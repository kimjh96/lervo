// What a launch leaves of its settings: the session's file, and what the launch record says of it.
import type { HostedLaunch } from "@lervo/adapter-contract";

import type { HostedLaunchRecord } from "./hosted-launch-record.js";
import { settingsFileDigest, writeLaunchSettings } from "./hosted-session-settings.js";
import { writtenTerminalHooks, type HostedTerminalHookPlan } from "./hosted-terminal-hooks.js";

/** The launch, the terminal hooks planned for it, and what is known of its session. */
export interface SettledLaunch {
  readonly launch: Pick<HostedLaunch, "settingsFile">;
  readonly terminal: HostedTerminalHookPlan | undefined;
  /** Whether the session runs already; asked only when its file says otherwise than the launch. */
  readonly runs: () => Promise<boolean>;
  /** The record from before this launch, which says what a session that runs started with. */
  readonly earlier: Pick<HostedLaunchRecord, "terminalHooks">;
}

/**
 * Writes the launch's settings file and answers what the launch record says of it: always what the
 * session's provider starts from, or started from when it runs already and keeps its file. A record
 * that named the launch's own settings then told of hooks and a file no process had (pli_6c4051d6).
 */
export async function settleLaunchSettings({
  launch,
  terminal,
  runs,
  earlier,
}: SettledLaunch): Promise<Pick<HostedLaunchRecord, "settingsDigest" | "terminalHooks">> {
  const file = launch.settingsFile;
  if (file === null) return { settingsDigest: null };
  const started = await writeLaunchSettings(file, runs);
  const planned = terminal === undefined ? undefined : writtenTerminalHooks(terminal, file);
  const terminalHooks = started === null ? planned : earlier.terminalHooks;
  return {
    settingsDigest: settingsFileDigest(started ?? file),
    ...(terminalHooks === undefined ? {} : { terminalHooks }),
  };
}
