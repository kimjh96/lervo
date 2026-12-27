/** The two fields of `workspace.list` in which a core names what it answers beyond the base commands. */

/**
 * The most names `commands` may hold while session hosts through 0.27.24 are in use: they refuse
 * the whole workspace list past it, so the conversations would not show.
 */
export const ADVERTISED_NAMES_FIRST_BOUND = 64;

const advertisedNameSchema = {
  type: "string",
  pattern: "^[a-z]+(\\.[a-z_]+)+$",
  maxLength: 64,
} as const;

/**
 * `commands`: the application commands this core answers, and the core-link requests it advertises,
 * such as `session.exited`. An older core omits it and answers only the base commands. Session hosts
 * through 0.27.24 refuse a list of more than {@link ADVERTISED_NAMES_FIRST_BOUND}, so names added
 * since are in `laterCommands`.
 */
export const advertisedCommandsSchema = {
  type: "array",
  maxItems: 128,
  uniqueItems: true,
  items: advertisedNameSchema,
} as const;

/**
 * `laterCommands`: the names added since `commands` was full. A session host that reads them hands
 * the interface one list, in `commands`; an older one ignores them. They have no bound: one would
 * refuse the whole workspace list again on the day a core passed it.
 */
export const laterCommandsSchema = {
  type: "array",
  uniqueItems: true,
  items: advertisedNameSchema,
} as const;
