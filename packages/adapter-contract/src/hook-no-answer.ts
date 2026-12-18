/**
 * What a provider hook prints when it has no decision and no context for the provider: nothing.
 * Every provider reads an empty answer with exit 0 as "go on", as it does when Lervo is not
 * installed (ADR-0539). Claude Code keeps no transcript entry for an empty answer, where `{}`
 * left one on every tool call (ADR-0827).
 */
export const HOOK_NO_ANSWER = "";
