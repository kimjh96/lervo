// ADR-0728: the attention items of the session block hosted launches append to the system prompt.
import type {
  SessionBlockLargeAttentionItemV1,
  SessionBlockUnsupportedAttentionItemV1,
} from "@lervo/application-contract";

import type { SessionBlockRecord } from "./session-block-size.js";

/**
 * One `session_block_large` item while the newest launch's block is above its threshold, and one
 * `session_block_unsupported` item while the newest launch of a provider could not carry one.
 */
export function sessionBlockAttentionItems(
  record: SessionBlockRecord | null | undefined,
): (SessionBlockLargeAttentionItemV1 | SessionBlockUnsupportedAttentionItemV1)[] {
  if (record === null || record === undefined) return [];
  const items: (SessionBlockLargeAttentionItemV1 | SessionBlockUnsupportedAttentionItemV1)[] = [];
  const measure = record.sessionBlock;
  if (measure !== null && measure.characters > measure.threshold)
    items.push({
      schemaVersion: 1,
      kind: "session_block_large",
      itemId: "session_block_large",
      state: "observed",
      characters: measure.characters,
      threshold: measure.threshold,
      rules: measure.rules,
      instructions: measure.instructions,
      largestRules: measure.largestRules.map((rule) => ({ ...rule })),
      unplacedRules: measure.unplacedRules,
      launchedAt: measure.at,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction:
        `The newest hosted launch appended a session block of ${measure.characters} characters, above ${measure.threshold}, ` +
        `with ${measure.rules} owner rules and ${measure.instructions} instructions; ${measure.unplacedRules} rules are still unplaced. ` +
        "Nothing was cut. Narrowing rules to the actions they govern shortens it (ADR-0729).",
    });
  const unsupported = record.unsupported;
  if (unsupported !== null)
    items.push({
      schemaVersion: 1,
      kind: "session_block_unsupported",
      itemId: `session_block_unsupported:${unsupported.provider}`,
      state: "observed",
      provider: unsupported.provider,
      version: unsupported.version,
      launchedAt: unsupported.at,
      actionOwner: "user",
      requiresUserAction: true,
      blocking: false,
      instruction:
        `The installed ${unsupported.provider} CLI${unsupported.version === null ? "" : ` ${unsupported.version}`} cannot take the session block in its system prompt, ` +
        "so hosted sessions launch without it and receive the owner rules through hooks. Upgrade the CLI to carry it.",
    });
  return items;
}

/** Who acts on a session block item: an agent narrows rules; only the owner upgrades the CLI. */
export function sessionBlockStep(
  item: SessionBlockLargeAttentionItemV1 | SessionBlockUnsupportedAttentionItemV1,
) {
  return item.kind === "session_block_large"
    ? {
        actor: "knowledge derivation",
        consequence: null,
        waitingSince: item.launchedAt,
        recommendation: "Place or narrow the unplaced owner rules; the block is never cut",
        inspectCommand: "lervo knowledge rules",
      }
    : {
        actor: "owner",
        consequence: "owner_host_software",
        waitingSince: item.launchedAt,
        recommendation: `Upgrade the ${item.provider} CLI${item.version === null ? "" : ` from ${item.version}`}`,
        inspectCommand: "lervo application attention --json",
      };
}

/** The one-line summary the attention report prints. */
export function sessionBlockSummary(
  item: SessionBlockLargeAttentionItemV1 | SessionBlockUnsupportedAttentionItemV1,
): string {
  return item.kind === "session_block_large"
    ? `${item.characters} of ${item.threshold} characters · ${item.rules} rules, ${item.unplacedRules} unplaced · longest ${item.largestRules.map((rule) => `${rule.ruleId} ${rule.characters}`).join(", ")} · ${item.launchedAt}`
    : `${item.provider} ${item.version ?? "unknown version"} · launched without the block · ${item.launchedAt}`;
}
