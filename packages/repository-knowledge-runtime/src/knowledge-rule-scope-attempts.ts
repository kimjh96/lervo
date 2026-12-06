// When this host last derived each rule's scope, and on which inputs (rule lifecycle, "Deriving
// scope"). A result that changes nothing publishes no version, so the profile cannot say when a
// retry ran; this host-private record does, and keeps retries from repeating every cycle. It also
// holds a proposal whose check has not run yet, so no provider call is spent twice.
import { resolve } from "node:path";

import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

const STATE_ROOT = ".lervo/state/knowledge";
const STATE_FILE = "rule-scope-attempts.json";
const HASH = /^sha256:[a-f0-9]{64}$/u;

export interface KnowledgeRuleScopeAttempt {
  /** The rule text the attempt derived. */
  contentHash: string;
  inputsDigest: string;
  at: string;
}

/**
 * A proposal whose check could not run in the call it came with. The resident gives a cycle one
 * provider call, so the next cycle with a call runs the check on it rather than proposing again.
 * It holds only while the rule's text and the derivation's inputs are the ones it was made on.
 */
export interface KnowledgeRuleScopeHeldProposal {
  contentHash: string;
  inputsDigest: string;
  value: unknown;
  at: string;
}

/**
 * The calls made outside the foreground share to place one owner rule text no derivation had
 * decided (ADR-0733). At most two are made per text, so a provider that keeps failing cannot turn
 * the exemption into a stream of calls; later ones take the share like any derivation.
 */
export interface KnowledgeRuleScopePlacementCalls {
  contentHash: string;
  calls: number;
}

export interface KnowledgeRuleScopeState {
  attempts: Record<string, KnowledgeRuleScopeAttempt>;
  held: Record<string, KnowledgeRuleScopeHeldProposal>;
  placements: Record<string, KnowledgeRuleScopePlacementCalls>;
}

/** Proposals held at once; one call per cycle leaves one waiting, so this bound is never reached. */
const MAXIMUM_HELD = 4;

const identified = (value: Partial<KnowledgeRuleScopeAttempt> | undefined) =>
  HASH.test(value?.contentHash ?? "") &&
  HASH.test(value?.inputsDigest ?? "") &&
  Number.isFinite(Date.parse(value?.at ?? ""));

/** The record; a missing or unreadable one reads as empty, which only costs a provider call. */
export async function readKnowledgeRuleScopeState(root: string): Promise<KnowledgeRuleScopeState> {
  const value = (await readPrivate(resolve(root, STATE_ROOT, STATE_FILE))) as {
    schemaVersion?: unknown;
    attempts?: Record<string, Partial<KnowledgeRuleScopeAttempt>>;
    held?: Record<string, Partial<KnowledgeRuleScopeHeldProposal>>;
    placements?: Record<string, Partial<KnowledgeRuleScopePlacementCalls>>;
  } | null;
  if (value?.schemaVersion !== 1) return { attempts: {}, held: {}, placements: {} };
  const entries = <T>(
    record: Record<string, Partial<T>> | undefined,
    keep: (item: Partial<T>) => boolean,
  ) =>
    Object.fromEntries(
      Object.entries(typeof record === "object" && record !== null ? record : {}).filter(
        ([, item]) => keep(item),
      ),
    ) as Record<string, T>;
  return {
    attempts: entries<KnowledgeRuleScopeAttempt>(value.attempts, identified),
    held: entries<KnowledgeRuleScopeHeldProposal>(
      value.held,
      (item) => identified(item) && item.value !== undefined,
    ),
    placements: entries<KnowledgeRuleScopePlacementCalls>(
      value.placements,
      (item) =>
        HASH.test(item?.contentHash ?? "") &&
        Number.isInteger(item?.calls) &&
        (item?.calls ?? -1) >= 0,
    ),
  };
}

/** Keeps what the store's rules still need, so the record never outgrows the rules. */
export async function writeKnowledgeRuleScopeState(
  root: string,
  state: KnowledgeRuleScopeState,
  ruleIds: ReadonlySet<string>,
): Promise<void> {
  const current = <T>(record: Record<string, T>) =>
    Object.entries(record).filter(([ruleId]) => ruleIds.has(ruleId));
  await writePrivate(root, STATE_ROOT, STATE_FILE, {
    schemaVersion: 1,
    attempts: Object.fromEntries(current(state.attempts)),
    held: Object.fromEntries(
      current(state.held)
        .sort(([, left], [, right]) => (left.at < right.at ? 1 : -1))
        .slice(0, MAXIMUM_HELD),
    ),
    placements: Object.fromEntries(current(state.placements)),
  });
}
