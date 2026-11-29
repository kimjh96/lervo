/**
 * ADR-0672: the Node configuration fields of the removed Discord surface. This list must equal
 * `REMOVED_CONFIG_FIELDS` in `apps/node-runtime/src/discord-config-removal.ts`; a test
 * keeps them equal. The guarded service transition accepts their deletion as a reviewed change.
 */
export const REMOVED_DISCORD_CONFIG_FIELDS = [
  "discordConversation",
  "discordConversations",
  "outcomeSupervision.resultOrigin",
];

const record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** A copy of `config` without the removed Discord fields, and the field paths it removed. */
export function omitRemovedDiscordConfig(config) {
  const copy = structuredClone(config);
  const removed = [];
  if (!record(copy)) return { config: copy, removed };
  for (const field of REMOVED_DISCORD_CONFIG_FIELDS) {
    const [head, tail] = field.split(".");
    if (tail === undefined) {
      if (copy[head] === undefined) continue;
      delete copy[head];
    } else {
      if (!record(copy[head]) || copy[head][tail] === undefined) continue;
      delete copy[head][tail];
    }
    removed.push(field);
  }
  return { config: copy, removed };
}
