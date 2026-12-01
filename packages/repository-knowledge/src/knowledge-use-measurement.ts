/**
 * The used share of owner rules (delivery, "Observing injection and use"): `used` over `loaded`,
 * per rule, per repository, and per adapter. Every count is of rule loads, one per rule per
 * session, so a rule loaded twice in one session after a compaction counts once; per rule that is
 * a count of sessions. A rule is `used` in a session only when that session's acknowledgement
 * names it (invariant 3: nothing is inferred from delivery alone).
 *
 * Only a session that recorded an acknowledgement, even one that applied none, can show use or
 * non-use. A load in a session that never acknowledged anything is counted apart, as
 * `loadedUnacknowledged`, so a share stays unknown until acknowledgements exist instead of reading
 * as zero. A named rule the session never loaded is counted apart too, since it may have been read
 * some other way.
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
  /** Rule loads in sessions that acknowledged: one per rule per session. */
  loaded: number;
  /** Of those, loads the session's acknowledgement named. */
  used: number;
  /** `used` over `loaded`, or null when no acknowledged session loaded anything. */
  usedShare: number | null;
  /** Rule loads in sessions that never acknowledged, so neither used nor unused is known. */
  loadedUnacknowledged: number;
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
  loadedUnacknowledged = 0;
  count(): KnowledgeUseCount {
    return {
      loaded: this.loaded,
      used: this.used,
      usedShare: this.loaded === 0 ? null : this.used / this.loaded,
      loadedUnacknowledged: this.loadedUnacknowledged,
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
    // An acknowledgement that applied none still says which rules were used; no record says nothing.
    const sessionNamed = named.get(sessionDigest);
    for (const ruleId of session.loaded) {
      const used = sessionNamed?.has(ruleId) === true;
      const ruleAdapters = byRuleAdapter.get(ruleId) ?? new Map<string, Tally>();
      byRuleAdapter.set(ruleId, ruleAdapters);
      for (const counter of [
        repository,
        tally(byAdapter, session.adapter),
        tally(byRule, ruleId),
        tally(ruleAdapters, session.adapter),
      ]) {
        if (sessionNamed === undefined) counter.loadedUnacknowledged += 1;
        else {
          counter.loaded += 1;
          if (used) counter.used += 1;
        }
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
