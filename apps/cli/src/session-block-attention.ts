// ADR-0728: the attention items of the session block hosted launches append to the system prompt.
import type {
  SessionBlockLargeAttentionItemV1,
  SessionBlockUncheckedAttentionItemV1,
  SessionBlockUnsupportedAttentionItemV1,
} from "@lervo/application-contract";

import type { SessionBlockRecord, SessionBlockUnchecked } from "./session-block-size.js";

type SessionBlockItem =
  | SessionBlockLargeAttentionItemV1
  | SessionBlockUnsupportedAttentionItemV1
  | SessionBlockUncheckedAttentionItemV1;

/**
 * One `session_block_large` item while the newest launch's block is above its threshold, one
 * `session_block_unsupported` item while the newest launch of a provider found its CLI too old,
 * and one `session_block_unchecked` item while the newest could not tell.
 */
export function sessionBlockAttentionItems(
  record: SessionBlockRecord | null | undefined,
): SessionBlockItem[] {
  if (record === null || record === undefined) return [];
  const items: SessionBlockItem[] = [];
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
  if (record.unchecked !== null) items.push(uncheckedItem(record.unchecked));
  return items;
}

function uncheckedItem(unchecked: SessionBlockUnchecked): SessionBlockUncheckedAttentionItemV1 {
  return {
    schemaVersion: 1,
    kind: "session_block_unchecked",
    itemId: `session_block_unchecked:${unchecked.provider}`,
    state: "observed",
    provider: unchecked.provider,
    version: unchecked.version,
    reason: unchecked.reason,
    launchedAt: unchecked.at,
    actionOwner: "agent",
    requiresUserAction: false,
    blocking: false,
    instruction:
      `Lervo could not tell whether the installed ${unchecked.provider} CLI${unchecked.version === null ? "" : ` ${unchecked.version}`} takes the session block (${unchecked.reason}), ` +
      "so the newest hosted launch ran without it and its session receives the owner rules through hooks. The next launch asks again.",
  };
}

/**
 * Who acts on a session block item: an agent narrows rules, a probe that could not tell is asked
 * again at the next launch, and only the owner upgrades a CLI that is too old.
 */
export function sessionBlockStep(item: SessionBlockItem) {
  if (item.kind === "session_block_large")
    return {
      actor: "knowledge derivation",
      consequence: null,
      waitingSince: item.launchedAt,
      recommendation: "Place or narrow the unplaced owner rules; the block is never cut",
      inspectCommand: "lervo knowledge rules",
    };
  if (item.kind === "session_block_unchecked")
    return {
      actor: "hosted launch",
      consequence: null,
      waitingSince: item.launchedAt,
      recommendation: `None: the next launch reads the ${item.provider} CLI's help again (${item.reason})`,
      inspectCommand: "lervo application attention --json",
    };
  return {
    actor: "owner",
    consequence: "owner_host_software",
    waitingSince: item.launchedAt,
    recommendation: `Upgrade the ${item.provider} CLI${item.version === null ? "" : ` from ${item.version}`}`,
    inspectCommand: "lervo application attention --json",
  };
}

/** The one-line summary the attention report prints. */
export function sessionBlockSummary(item: SessionBlockItem): string {
  if (item.kind === "session_block_large")
    return `${item.characters} of ${item.threshold} characters · ${item.rules} rules, ${item.unplacedRules} unplaced · longest ${item.largestRules.map((rule) => `${rule.ruleId} ${rule.characters}`).join(", ")} · ${item.launchedAt}`;
  const why =
    item.kind === "session_block_unchecked" ? `could not tell (${item.reason})` : "too old";
  return `${item.provider} ${item.version ?? "unknown version"} · ${why} · launched without the block · ${item.launchedAt}`;
}
