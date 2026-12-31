import { recordEffectNotice } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import { agentMemoryCanonUnchecked } from "./agent-memory-canon-state.js";
import type { StoredAgentMemory } from "./agent-memory-store.js";
import { AGENT_MEMORY_STATE_BYTES } from "./agent-memory-git.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";
import { readDeliverableKnowledgeRules } from "./knowledge-store-reads.js";

/**
 * The team lessons offered to the owner as a rule or a skill (ADR-0693 decision 8), by item and
 * the content hash offered. Kept apart from the rise so `promote` can tell an offered lesson from
 * any other without loading the provider path.
 */
const STATE_ROOT = ".lervo/state/knowledge/agent-memory";
const STATE_FILE = "offers.json";

export async function readAgentMemoryOffers(root: string): Promise<Record<string, string>> {
  const state = (await readPrivate(root, STATE_ROOT, STATE_FILE, AGENT_MEMORY_STATE_BYTES)) as {
    offered?: unknown;
  } | null;
  return state?.offered !== null && typeof state?.offered === "object"
    ? (state.offered as Record<string, string>)
    : {};
}

/** Writes the offers, keeping only items that still exist. */
export async function writeAgentMemoryOffers(
  root: string,
  offered: Record<string, string>,
  current: ReadonlySet<string>,
): Promise<void> {
  await writePrivate(
    root,
    STATE_ROOT,
    STATE_FILE,
    {
      schemaVersion: 1,
      offered: Object.fromEntries(
        Object.entries(offered).filter(([itemId]) => current.has(itemId)),
      ),
    },
    AGENT_MEMORY_STATE_BYTES,
  );
}

const OFFER_AFTER_MS = 14 * 86_400_000;

/** Whether `stored` is an awake team lesson that nothing holds back and no word of is outdated. */
export function awakeAgentMemoryLesson(stored: StoredAgentMemory): boolean {
  const { entry } = stored;
  return (
    (entry.kind === "decision" || entry.kind === "feedback") &&
    entry.anchors.length === 0 &&
    (entry.dormant ?? null) === null &&
    (entry.heldAgainstCanon ?? null) === null &&
    (entry.outdatedParts ?? null) === null
  );
}

/**
 * Offers each repository lesson that held for 14 days as a rule or a skill, once per version: the
 * offers made are kept in a private state file, not left to the notice journal's window. Only a
 * lesson the check against canon settled as consistent is offered, and the notice names that
 * check, never one that did not run.
 */
export async function offerAgentMemoryGrowth(
  root: string,
  store: KnowledgeStoreStorage,
  entries: readonly StoredAgentMemory[],
  now: Date,
  /** Every agent memory item in the store, readable or not: offers are pruned against these. */
  items: ReadonlySet<string> = new Set(entries.map((stored) => stored.itemId)),
): Promise<number> {
  const due = entries.filter((stored) => {
    const rise = stored.entry.rise ?? null;
    return (
      stored.entry.level === "repository" &&
      rise !== null &&
      awakeAgentMemoryLesson(stored) &&
      rise.shape !== "fact" &&
      now.getTime() - Date.parse(rise.at) >= OFFER_AFTER_MS
    );
  });
  if (due.length === 0) return 0;
  const offered = await readAgentMemoryOffers(root);
  const rules = await readDeliverableKnowledgeRules(store, root);
  const unsettled = await agentMemoryCanonUnchecked(root, due, rules.ruleSetDigest);
  let count = 0;
  for (const stored of due) {
    if (offered[stored.itemId] === stored.contentHash || unsettled.has(stored.itemId)) continue;
    const rule = stored.entry.rise!.shape === "instruction";
    await recordEffectNotice(root, {
      noticeId: `agent_memory_offer:${stored.itemId}:${stored.contentHash}`,
      occurredAt: now.toISOString(),
      effect: rule ? "agent_memory_rule_offer" : "agent_memory_skill_candidate",
      targets: [stored.itemId],
      reason: rule
        ? `The team's lesson "${stored.entry.subject}" held for 14 days; if it is a rule for every agent, say it in the app in your own words`
        : `The team's procedure "${stored.entry.subject}" held for 14 days; if every agent needs it, write it as a skill in the repository`,
      crossCheck: { reviewers: ["check against owner rules"], verdict: "consistent" },
      undo: `lervo agent memory retire ${stored.itemId}`,
    });
    offered[stored.itemId] = stored.contentHash;
    count += 1;
  }
  await writeAgentMemoryOffers(root, offered, items);
  return count;
}
