// The owner's performance targets, each a p95 measured in the installed product (owner rule
// rule_d8bea443457b2c2df999b730). Only the targets a Lervo report judges are named here; a target
// a report starts to judge is added here, never written where it is judged.

/** The time a Lervo hook adds to one agent tool call, from the hook's start to its answer. */
export const TOOL_HOOK_P95_TARGET_MS = 200;
/** The one hook kind that target judges. */
export const TOOL_HOOK_KIND = "tool";
