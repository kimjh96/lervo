// When this host last derived each rule's scope, and on which inputs (rule lifecycle, "Deriving
// scope"). A result that changes nothing publishes no version, so the profile cannot say when a
// retry ran; this host-private record does, and keeps retries from repeating every cycle. It also
// holds a proposal whose check has not run yet, so no provider call is spent twice.
import { lervoRelativePaths } from "@lervo/project";
import { resolve } from "node:path";

import {
  validKnowledgeRuleScopeAnswerSource,
  type KnowledgeRuleScopeAnswerSource,
} from "@lervo/repository-knowledge";
import { withSqliteFileLock } from "@lervo/sqlite-connection";

import {
  MAXIMUM_PER_ITEM_RECORD_BYTES,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";

const STATE_ROOT = lervoRelativePaths.knowledgeState;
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
 * It holds while the rule's text and the instructions are the ones it was made on. The repository
 * map may change meanwhile, because the check judges the proposal on the current one: most commits
 * change the map, so dropping the proposal then would pay for it again (ADR-1010).
 */
export interface KnowledgeRuleScopeHeldProposal {
  contentHash: string;
  instructionsDigest: string;
  value: unknown;
  /** Who made it; absent in one held by a version that did not record it. */
  source?: KnowledgeRuleScopeAnswerSource;
  /** The search its check needs failed, so other rules go before it (ADR-1010). */
  searchFailed?: true;
  at: string;
}

/**
 * An owner rule text marked for placement when the owner's statement of it was applied, and the
 * calls made outside the foreground share to place it (ADR-0733). Only a marked text gets them, at
 * most two, so a provider that keeps failing cannot turn the exemption into a stream of calls, and
 * a stale scope or a rule left from before is derived through the share like any other.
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

/** Whether an entry names the text and the digest it was made on, and when. */
const identified = (
  value: { contentHash?: string; at?: string } | undefined,
  digest: string | undefined,
) =>
  HASH.test(value?.contentHash ?? "") &&
  HASH.test(digest ?? "") &&
  Number.isFinite(Date.parse(value?.at ?? ""));

/** The record; a missing or unreadable one reads as empty, which only costs a provider call. */
export async function readKnowledgeRuleScopeState(root: string): Promise<KnowledgeRuleScopeState> {
  const value = (await readPrivate(
    root,
    STATE_ROOT,
    STATE_FILE,
    MAXIMUM_PER_ITEM_RECORD_BYTES,
  )) as {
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
    attempts: entries<KnowledgeRuleScopeAttempt>(value.attempts, (item) =>
      identified(item, item?.inputsDigest),
    ),
    held: entries<KnowledgeRuleScopeHeldProposal>(
      value.held,
      (item) =>
        identified(item, item?.instructionsDigest) &&
        item.value !== undefined &&
        (item.source === undefined || validKnowledgeRuleScopeAnswerSource(item.source)),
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
async function writeKnowledgeRuleScopeState(
  root: string,
  state: KnowledgeRuleScopeState,
  ruleIds: ReadonlySet<string>,
): Promise<void> {
  const current = <T>(record: Record<string, T>) =>
    Object.entries(record).filter(([ruleId]) => ruleIds.has(ruleId));
  await writePrivate(
    root,
    STATE_ROOT,
    STATE_FILE,
    {
      schemaVersion: 1,
      attempts: Object.fromEntries(current(state.attempts)),
      held: Object.fromEntries(current(state.held)),
      placements: Object.fromEntries(current(state.placements)),
    },
    MAXIMUM_PER_ITEM_RECORD_BYTES,
  );
}

/** Every change to the record happens under this lock, on what the record holds at that moment. */
const LOCK_PATH = `${STATE_ROOT}/${STATE_FILE}.lock`;

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/** Applies one writer's changes to a section: what it set, and what it removed if still as read. */
function applyChanges<T>(
  latest: Record<string, T>,
  base: Record<string, T>,
  changed: Record<string, T>,
): void {
  for (const ruleId of new Set([...Object.keys(base), ...Object.keys(changed)])) {
    const before = base[ruleId];
    const after = changed[ruleId];
    if (same(before, after)) continue;
    if (after !== undefined) latest[ruleId] = after;
    else if (same(latest[ruleId], before)) delete latest[ruleId];
  }
}

/**
 * Writes the changes one writer made to the record it read as `base`, under the record's lock and
 * onto what the record holds now. Writers read the record before provider calls that take minutes,
 * so writing their whole copy back would undo what another wrote meanwhile: a placement mark intake
 * left, or a count. A placement count applies only to the text it was counted for, so a newer
 * mark for the rule stays. `ruleIds` reads the store's owner rules inside the lock, and entries
 * for rules it no longer holds are dropped; a mark is written only after its rule is published,
 * so a marked rule is always among them.
 */
export async function writeKnowledgeRuleScopeChanges(
  root: string,
  base: KnowledgeRuleScopeState,
  changed: KnowledgeRuleScopeState,
  ruleIds: () => Promise<ReadonlySet<string>>,
): Promise<void> {
  await withSqliteFileLock(resolve(root, LOCK_PATH), async () => {
    const latest = await readKnowledgeRuleScopeState(root);
    applyChanges(latest.attempts, base.attempts, changed.attempts);
    applyChanges(latest.held, base.held, changed.held);
    for (const [ruleId, entry] of Object.entries(changed.placements)) {
      if (same(base.placements[ruleId], entry)) continue;
      const now = latest.placements[ruleId];
      if (now === undefined || now.contentHash === entry.contentHash)
        latest.placements[ruleId] = {
          contentHash: entry.contentHash,
          calls: Math.max(now?.calls ?? 0, entry.calls),
        };
    }
    await writeKnowledgeRuleScopeState(root, latest, await ruleIds());
  });
}

/**
 * Marks a rule text the owner's statement just applied without a scope, so the resident places it
 * outside the foreground share (ADR-0733). Called only after the rule is published. A text marked
 * before keeps the calls it spent.
 */
export async function markKnowledgeRuleTextForPlacement(
  root: string,
  ruleId: string,
  contentHash: string,
): Promise<void> {
  await withSqliteFileLock(resolve(root, LOCK_PATH), async () => {
    const latest = await readKnowledgeRuleScopeState(root);
    if (latest.placements[ruleId]?.contentHash === contentHash) return;
    latest.placements[ruleId] = { contentHash, calls: 0 };
    const every = new Set([
      ...Object.keys(latest.attempts),
      ...Object.keys(latest.held),
      ...Object.keys(latest.placements),
    ]);
    await writeKnowledgeRuleScopeState(root, latest, every);
  });
}
