/**
 * The used share of owner rules (delivery, "Observing injection and use"): `used` over `loaded`,
 * per rule, per repository, and per adapter. Both count distinct sessions, so a rule loaded twice
 * in one session after a compaction counts once. A rule is `used` in a session only when that
 * session's acknowledgement names it, and only where the session loaded it (invariant 3: nothing
 * is inferred from delivery alone). A named rule the session never loaded is counted apart, since
 * it may have been read some other way.
 */
export interface KnowledgeUseDelivery {
  sessionDigest: string;
  adapter: string;
  loadedRuleIds: readonly string[];
}

export interface KnowledgeUseAcknowledgement {
  sessionDigest: string;
  appliedRuleIds: readonly string[];
}

export interface KnowledgeUseCount {
  /** Sessions that received the rule's full text. */
  loaded: number;
  /** Of those, sessions whose acknowledgement named the rule. */
  used: number;
  /** `used` over `loaded`, or null when nothing was loaded. */
  usedShare: number | null;
}

export interface KnowledgeUseMeasurement {
  repository: KnowledgeUseCount;
  byAdapter: Record<string, KnowledgeUseCount>;
  byRule: Record<string, KnowledgeUseCount & { byAdapter: Record<string, KnowledgeUseCount> }>;
  /** Rules an acknowledgement named in a session that never loaded them, by rule. */
  namedWithoutDelivery: Record<string, number>;
}

class Tally {
  loaded = 0;
  used = 0;
  count(): KnowledgeUseCount {
    return {
      loaded: this.loaded,
      used: this.used,
      usedShare: this.loaded === 0 ? null : this.used / this.loaded,
    };
  }
}

function tally<K extends string>(tallies: Map<K, Tally>, key: K): Tally {
  let found = tallies.get(key);
  if (found === undefined) tallies.set(key, (found = new Tally()));
  return found;
}

export function measureKnowledgeUse(input: {
  deliveries: readonly KnowledgeUseDelivery[];
  acknowledgements: readonly KnowledgeUseAcknowledgement[];
}): KnowledgeUseMeasurement {
  // Each session's adapter and the rules it loaded.
  const sessions = new Map<string, { adapter: string; loaded: Set<string> }>();
  for (const delivery of input.deliveries) {
    let session = sessions.get(delivery.sessionDigest);
    if (session === undefined)
      sessions.set(
        delivery.sessionDigest,
        (session = { adapter: delivery.adapter, loaded: new Set() }),
      );
    for (const ruleId of delivery.loadedRuleIds) session.loaded.add(ruleId);
  }
  const named = new Map<string, Set<string>>();
  for (const acknowledgement of input.acknowledgements) {
    const rules = named.get(acknowledgement.sessionDigest) ?? new Set<string>();
    for (const ruleId of acknowledgement.appliedRuleIds) rules.add(ruleId);
    named.set(acknowledgement.sessionDigest, rules);
  }

  const repository = new Tally();
  const byAdapter = new Map<string, Tally>();
  const byRule = new Map<string, Tally>();
  const byRuleAdapter = new Map<string, Map<string, Tally>>();
  for (const [sessionDigest, session] of sessions) {
    const sessionNamed = named.get(sessionDigest) ?? new Set<string>();
    for (const ruleId of session.loaded) {
      const used = sessionNamed.has(ruleId);
      const ruleAdapters = byRuleAdapter.get(ruleId) ?? new Map<string, Tally>();
      byRuleAdapter.set(ruleId, ruleAdapters);
      for (const counter of [
        repository,
        tally(byAdapter, session.adapter),
        tally(byRule, ruleId),
        tally(ruleAdapters, session.adapter),
      ]) {
        counter.loaded += 1;
        if (used) counter.used += 1;
      }
    }
  }
  const namedWithoutDelivery: Record<string, number> = {};
  for (const [sessionDigest, rules] of named) {
    const loaded = sessions.get(sessionDigest)?.loaded;
    for (const ruleId of rules)
      if (loaded?.has(ruleId) !== true)
        namedWithoutDelivery[ruleId] = (namedWithoutDelivery[ruleId] ?? 0) + 1;
  }
  const counts = (tallies: Map<string, Tally>) =>
    Object.fromEntries(
      [...tallies]
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([key, value]) => [key, value.count()]),
    );
  return {
    repository: repository.count(),
    byAdapter: counts(byAdapter),
    byRule: Object.fromEntries(
      [...byRule]
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([ruleId, value]) => [
          ruleId,
          { ...value.count(), byAdapter: counts(byRuleAdapter.get(ruleId)!) },
        ]),
    ),
    namedWithoutDelivery,
  };
}
