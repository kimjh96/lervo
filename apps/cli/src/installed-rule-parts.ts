// How many session-start handlers carry the rules (ADR-0719), as the settings files that the provider
// merges into the session hold them now. A checkout whose settings an older release wrote holds
// fewer than this release writes (ADR-1096), so a start asks here instead of counting its own.
import {
  installedRuleParts,
  providerHookSettingsFiles,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import { settingsText } from "./hosted-terminal-hooks.js";

/** The part handlers that run at a session start from `source`; 0 when no settings file has one. */
export async function rulePartHandlersAt(
  provider: TerminalIntegrationProvider,
  executionRoot: string,
  source: string,
): Promise<number> {
  const files = providerHookSettingsFiles(provider, executionRoot);
  const settings = (await Promise.all(files.map(settingsText))).filter(
    (text): text is string => text !== null,
  );
  return installedRuleParts(provider, settings, source);
}
