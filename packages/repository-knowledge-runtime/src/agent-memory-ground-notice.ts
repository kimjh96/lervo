import type { AgentMemoryGroundWhole } from "@lervo/repository-knowledge";

import type { EffectNotice } from "./agent-memory-ground-state.js";
import type { StoredAgentMemory } from "./agent-memory-store.js";

const EFFECT = "agent_memory_dormant";
const REVIEWERS = ["two separate judgments of its ground"];
const REASONS: Record<
  AgentMemoryGroundWhole["verdict"],
  (subject: string, shownIn: string) => string
> = {
  changed: (subject, shownIn) =>
    `${shownIn} shows that something "${subject}" states is no longer so, so it is no longer delivered`,
  over: (subject, shownIn) =>
    `"${subject}" only reports work that ended, as ${shownIn} shows, so it is no longer delivered`,
};
const undo = (subject: string) => `its agent records "${subject}" again`;

/** What the owner and agents are told when a judgment of its ground puts an entry to rest. */
export function groundRestNotice(
  { itemId, entry: { subject } }: StoredAgentMemory,
  { verdict, shown }: AgentMemoryGroundWhole,
  at: string,
): EffectNotice {
  return {
    noticeId: `${EFFECT}:${itemId}:outdated:${at}`,
    occurredAt: at,
    effect: EFFECT,
    targets: [itemId, shown.in],
    reason: REASONS[verdict](subject, shown.in),
    crossCheck: { reviewers: REVIEWERS, verdict: "agreed" },
    undo: undo(subject),
  };
}
