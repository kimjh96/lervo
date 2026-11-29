import { NodeRuntimeError } from "./errors.js";

/**
 * ADR-0672: Node configuration fields that Lervo removed with the Discord surface. `lervo upgrade`
 * deletes them, and a Node that still reads one refuses to start with `config_field_removed`.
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

/** Refuses a configuration that sets a removed field. The message carries key paths only. */
export function refuseRemovedConfigFields(value: unknown): void {
  const fields = removedConfigFields(value);
  if (fields.length === 0) return;
  throw new NodeRuntimeError(
    "config_field_removed",
    `The Node configuration still sets ${fields.join(", ")}, which Lervo removed with Discord. Run \`lervo upgrade\` to remove them and keep a backup, or delete them, then start the Node again.`,
  );
}
