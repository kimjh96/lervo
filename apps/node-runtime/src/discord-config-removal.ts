/**
 * ADR-0672: Node configuration fields that Lervo removed with the Discord surface. `lervo upgrade`
 * deletes them. A Node that still reads one ignores it, starts, and warns with
 * `config_field_ignored`, so a configuration the upgrade did not migrate never stops a Node.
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

/** The removed-field warning code: stable, so an operator can search the service log for it. */
export const REMOVED_CONFIG_FIELD_WARNING_CODE = "config_field_ignored";

/** One bounded warning line that names key paths only, never their values. */
export function removedConfigFieldsWarning(fields: readonly string[]): string {
  return `Lervo Node warning (${REMOVED_CONFIG_FIELD_WARNING_CODE}): the configuration still sets ${fields.join(", ")}, which Lervo removed with Discord; the Node ignores them. Run \`lervo upgrade\` or delete them.\n`;
}
