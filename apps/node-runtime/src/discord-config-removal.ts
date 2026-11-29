/**
 * ADR-0673: Node configuration fields that Lervo removed with the Discord surface. A Node that still
 * reads one ignores it, starts, and warns once per start with `node_config_discord_ignored`, so a
 * stale configuration never stops a Node. Lervo never deletes or rewrites these fields on any path.
 */
export const REMOVED_CONFIG_FIELDS = [
  "discordConversation",
  "discordConversations",
  "outcomeSupervision.resultOrigin",
] as const;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function split(field: string): [string, string | undefined] {
  return field.split(".") as [string, string | undefined];
}

/** The removed field paths that a raw Node configuration still sets, in a fixed order. */
export function removedConfigFields(value: unknown): string[] {
  if (!record(value)) return [];
  return REMOVED_CONFIG_FIELDS.filter((field) => {
    const [head, tail] = split(field);
    const parent = value[head];
    return tail === undefined ? parent !== undefined : record(parent) && parent[tail] !== undefined;
  });
}

/** A copy of a raw configuration without the removed fields; the input is unchanged. */
export function omitRemovedConfigFields(value: Record<string, unknown>): Record<string, unknown> {
  const fields = removedConfigFields(value);
  if (fields.length === 0) return value;
  const copy: Record<string, unknown> = { ...value };
  for (const field of fields) {
    const [head, tail] = split(field);
    if (tail === undefined) {
      delete copy[head];
      continue;
    }
    const parent = { ...(copy[head] as Record<string, unknown>) };
    delete parent[tail];
    copy[head] = parent;
  }
  return copy;
}

/** The warning code: stable, so an operator can search the service log for it. */
export const DISCORD_CONFIG_WARNING_CODE = "node_config_discord_ignored";

export interface DiscordConfigWarning {
  code: typeof DISCORD_CONFIG_WARNING_CODE;
  /** The configuration file itself, so an operator can clean it up. It is not a secret. */
  configPath: string;
  /** The Discord structures present, in a fixed order; never their values. */
  keys: string[];
  /** The number of `discordConversations[]` entries, 0 without that array. */
  entryCount: number;
}

const WARNING_KEYS = [
  "discordConversation",
  "discordConversations",
  "speaker.webhooks",
  "administration.webhookCredentialDirectory",
  "outcomeSupervision.resultOrigin",
] as const;

/** What a raw configuration still holds of Discord, or null when it holds nothing. */
export function discordConfigWarning(
  value: unknown,
  configPath: string,
): DiscordConfigWarning | null {
  if (!record(value) || removedConfigFields(value).length === 0) return null;
  const deployments = [
    ...(value.discordConversation === undefined ? [] : [value.discordConversation]),
    ...(Array.isArray(value.discordConversations) ? value.discordConversations : []),
  ].filter(record);
  const present = new Set<string>(removedConfigFields(value));
  for (const deployment of deployments) {
    if (record(deployment.speaker) && Array.isArray(deployment.speaker.webhooks))
      present.add("speaker.webhooks");
    if (
      record(deployment.administration) &&
      deployment.administration.webhookCredentialDirectory !== undefined
    )
      present.add("administration.webhookCredentialDirectory");
  }
  return {
    code: DISCORD_CONFIG_WARNING_CODE,
    configPath,
    keys: WARNING_KEYS.filter((key) => present.has(key)),
    entryCount: Array.isArray(value.discordConversations) ? value.discordConversations.length : 0,
  };
}

/** The fixed guidance after the fields; it names no value, path, or command. */
export const DISCORD_CONFIG_WARNING_GUIDANCE =
  "These fields are ignored and have no effect. Remove them only while the Node is stopped. Cleaning up the token files is the operator's choice.";

/** One startup-diagnostic line on standard error: the warning's fields, then the fixed guidance. */
export function discordConfigWarningLine(warning: DiscordConfigWarning): string {
  return `Lervo Node warning: ${JSON.stringify(warning)} ${DISCORD_CONFIG_WARNING_GUIDANCE}\n`;
}

/** ADR-0673: the removed fields a raw configuration sets and the one warning line they produce. */
export function ignoredConfigFields(
  value: unknown,
  configPath: string,
): { ignoredFields: string[]; warnings: string[] } {
  const warning = discordConfigWarning(value, configPath);
  return {
    ignoredFields: removedConfigFields(value),
    warnings: warning === null ? [] : [discordConfigWarningLine(warning)],
  };
}
