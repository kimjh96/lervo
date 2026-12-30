// What a hosted session's provider reads once, as it starts: its settings file.
import type { HostedSessionAdapter } from "./hosted-session.js";

/**
 * A hosted-session adapter whose provider reads its settings file only as it starts, so a session
 * that keeps running keeps the settings it started from (ADR-1076).
 */
export interface HostedSettingsReading {
  /**
   * Whether a session that started from the settings file `content` runs on a setting that a launch
   * writes otherwise now. Hook handlers do not count: they run whichever version of Lervo is installed.
   * One that the session lacks altogether is judged apart, from what the installer writes (ADR-1099).
   */
  settingsOutdated(content: string): boolean;
}

/** Whether `adapter` can tell that a session runs on outdated settings. */
export function readsSettings(
  adapter: HostedSessionAdapter,
): adapter is HostedSessionAdapter & HostedSettingsReading {
  return typeof (adapter as Partial<HostedSettingsReading>).settingsOutdated === "function";
}
