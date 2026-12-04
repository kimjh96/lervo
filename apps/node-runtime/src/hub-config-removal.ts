/**
 * ADR-0694: Node configuration fields that only served the retired Hub. A Node that still reads
 * one ignores it, whatever it holds, before any other check, starts, and warns once per start with
 * `node_config_hub_ignored`, so an old configuration never stops a Node. Lervo never deletes or
 * rewrites these fields on any path: an undo to a release with the Hub reads them again.
 */
export const RETIRED_HUB_CONFIG_FIELDS = [
  "hub",
  "sync",
  "remoteCommands",
  "workspaceCoordination",
] as const;

/** The warning code: stable, so an operator can search the service log for it. */
export const HUB_CONFIG_WARNING_CODE = "node_config_hub_ignored";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The retired Hub fields a raw Node configuration still sets, in a fixed order. */
export function retiredHubConfigFields(value: unknown): string[] {
  if (!record(value)) return [];
  return RETIRED_HUB_CONFIG_FIELDS.filter((field) => value[field] !== undefined);
}

/** A copy of a raw configuration without the retired Hub fields; the input is unchanged. */
export function omitRetiredHubConfigFields(
  value: Record<string, unknown>,
): Record<string, unknown> {
  const fields = retiredHubConfigFields(value);
  if (fields.length === 0) return value;
  const copy: Record<string, unknown> = { ...value };
  for (const field of fields) delete copy[field];
  return copy;
}

/** One startup-diagnostic line: the code and the field names, never their values. */
export function hubConfigWarningLine(fields: readonly string[]): string {
  return `Lervo Node warning: ${JSON.stringify({ code: HUB_CONFIG_WARNING_CODE, keys: fields })} The Hub is retired (ADR-0694), so these fields are ignored and have no effect. Remove them only while the Node is stopped; keep a backup if you may go back to a release with the Hub.\n`;
}

/** ADR-0694: the retired Hub fields a raw configuration sets and the one warning they produce. */
export function ignoredHubConfigFields(value: unknown): {
  ignoredFields: string[];
  warnings: string[];
} {
  const fields = retiredHubConfigFields(value);
  return {
    ignoredFields: fields,
    warnings: fields.length === 0 ? [] : [hubConfigWarningLine(fields)],
  };
}
