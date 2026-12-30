// Planning an owner statement against the knowledge store (ADR-0687, rollout step 4). Once the
// store holds a project's owner rules, a rule file left in the checkout until the cleanup pull
// request reaches it is read by no one, so a plan compares the statement with the store's rules.
// Restating a rule that is not active is a new statement, which the owner writer publishes and
// which reactivates the rule with its event. A dormant rule can still be replaced, so a statement
// that names it supersedes it; a superseded or retired rule is already out of force.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  generatedRulePath,
  inspectDurableInstructionCatalog,
  knowledgeRulePartsNote,
  knowledgeRuleProfileItemId,
  parseKnowledgeRuleProfile,
  scanConfiguredRepositoryKnowledge,
  type DurableInstructionCatalogInspection,
  type KnowledgeRuleHeldKept,
  type KnowledgeStoreLedger,
  type RepositoryKnowledgePolicy,
  type RepositoryKnowledgeScan,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import { readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import { knowledgeRulePartsNow } from "./knowledge-rule-holds-now.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";
import { StoredContentUnreadNow } from "./stored-object-failure.js";
import {
  knowledgeHeldAsFiles,
  knowledgeOwnerWriteRoute,
  withKnowledgeStoreAt,
} from "./knowledge-write-route.js";

const GENERATED_RULE_PATH = /^docs\/instructions\/generated\/(rule_[a-f0-9]{24})\.md$/u;

/**
 * A rule whose profile did not open now is in a state nobody knows: `readTarget`, `readTargetState`,
 * and `partsOver` throw `StoredContentUnreadNow` for it, so nothing is decided on its state and
 * the other rules are planned as ever.
 */
export interface StoreInstructionPlanning {
  /** A rule a statement may replace, by its former path: an active or dormant rule's text. */
  readRule(path: string): Promise<string | null>;
  /** The planned rule's own text when it is active; a restated inactive rule reads as absent. */
  readTarget(path: string): Promise<string | null>;
  /**
   * Owner rules a statement reactivates: dormant, superseded, or retired, and any whose stored
   * profile cannot be read, which delivery does not deliver either.
   */
  inactiveRuleIds: ReadonlySet<string>;
  /** The rules whose profile did not open now, by their former paths: `rules` lists them too. */
  rulesOfUnknownState: readonly string[];
  /**
   * The state a rule out of force is in, with the version that set its profile, such as
   * `dormant@12`; null for a rule in force or absent. A plan is named by it (pli_6b411deb).
   */
  readTargetState(path: string): Promise<string | null>;
  /** The rules in force, active or dormant, by their former paths: what capture compares with. */
  rules: ReadonlyArray<{ path: string; content: string; version: number }>;
  /**
   * The held rules each rule's statement left in force, with why, by rule ID, as its profile records
   * them (ADR-0782), except that a held rule whose text changed since is `rule_changed`: the
   * recorded reason judged text the rule no longer has. Absent for a rule whose profile records none.
   */
  heldKept: ReadonlyMap<string, readonly KnowledgeRuleHeldKept[]>;
  /**
   * The rules in force whose profile names a part the rule `ruleId` replaced, by their former paths
   * (ADR-1063). A statement that ends that rule is judged with them too, since what it had replaced
   * would hold again.
   */
  partlyReplacedBy(ruleId: string): readonly string[];
  /**
   * What delivery adds under a rule in force: its sentences that were replaced or have ended. Empty
   * for a rule that applies whole. A check that reads a rule's text reads this with it, so a
   * sentence that no longer holds never decides anything again.
   */
  partsNote(path: string): string;
  /**
   * The state of an active rule with sentences that were replaced or have ended, such as
   * `parts@12`; null for any other rule. Words the owner says now bring the whole rule back, so
   * they are planned as a new statement, named by this state.
   */
  partsOver(path: string): string | null;
  /** The rules in force that took the place of the rule's sentences now, by their former paths. */
  replacedPartsBy(path: string): readonly string[];
}

/**
 * When the owner said the words a plan is for. `said_now`: the words state a rule, so one with
 * sentences that are over is stated whole again. `said_before`: the words a stored rule came from
 * are read again, so what ended or was replaced since stays so.
 */
export type PlannedWords = "said_now" | "said_before";

/** Null for a profile that is gone, damaged, or none; one that did not open now is thrown. */
function unlessUnreadNow(error: unknown): null {
  if (error instanceof StoredContentUnreadNow) throw error;
  return null;
}

/**
 * The rule's state, or `unreadable` for a stored profile that cannot be read, with its profile when
 * one can be.
 */
async function planningProfile(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  ruleId: string,
): Promise<{ state: string; profile: StoredKnowledgeRuleProfile | null }> {
  const item = ledger.items.get(knowledgeRuleProfileItemId(ruleId));
  if (item !== undefined) {
    const stored = await readKnowledgeContent(storage, item.contentHash).then(
      parseKnowledgeRuleProfile,
      unlessUnreadNow,
    );
    if (stored === null) return { state: "unreadable", profile: null };
  }
  const profile = await readKnowledgeRuleProfile(storage, ledger, ruleId).catch(unlessUnreadNow);
  return { state: profile?.state ?? "active", profile };
}

/** The version an item's content last changed in, or 0 for one never written. */
function contentVersion(ledger: KnowledgeStoreLedger, itemId: string): number {
  return ledger.history.get(itemId)?.at(-1)?.version ?? 0;
}

/**
 * The recorded reasons that still describe each held rule's text: one whose text changed after the
 * rule's text was stated is `rule_changed`, since no check saw its new text (ADR-0782). The owner
 * writer is the only writer of a rule's text and records `heldKept` anew with each text, so the
 * profile's list dates from the rule's last content version.
 */
function keptForCurrentText(
  ledger: KnowledgeStoreLedger,
  ruleId: string,
  kept: readonly KnowledgeRuleHeldKept[],
): KnowledgeRuleHeldKept[] {
  const stated = contentVersion(ledger, ruleId);
  return kept.map((entry) =>
    contentVersion(ledger, entry.ruleId) > stated
      ? { ruleId: entry.ruleId, reason: "rule_changed" }
      : entry,
  );
}

/**
 * The readers a plan takes from a store snapshot, or none while the repository holds the rules, so
 * every plan of an owner statement reads the store the same way.
 */
export function storePlanReaders(store: StoreInstructionPlanning | null, words: PlannedWords) {
  if (store === null) return {};
  const { readRule, readTarget, readTargetState, partsOver } = store;
  if (words === "said_before") return { readRule, readTarget, readTargetState };
  return {
    readRule,
    readTarget: async (path: string) => (partsOver(path) === null ? readTarget(path) : null),
    readTargetState: async (path: string) => (await readTargetState(path)) ?? partsOver(path),
  };
}

/** The rule ID a generated rule path names, or undefined for any other path. */
export function generatedRuleIdOf(path: string): string | undefined {
  return GENERATED_RULE_PATH.exec(path)?.[1];
}

/**
 * A snapshot of the store's owner rules for planning, or null while the repository holds them.
 * It is read whole, so planning never holds the store open across a provider call.
 */
export async function storeInstructionPlanning(
  storage: KnowledgeStoreStorage,
): Promise<StoreInstructionPlanning | null> {
  if (knowledgeHeldAsFiles(knowledgeOwnerWriteRoute(storage))) return null;
  const ledger = readKnowledgeStore(storage);
  const replaceable = new Map<string, string>();
  const active = new Set<string>();
  const outOfForce = new Map<string, string>();
  const heldKept = new Map<string, readonly KnowledgeRuleHeldKept[]>();
  const partlyReplacedBy = new Map<string, Set<string>>();
  const partsNotes = new Map<string, string>();
  const partsOver = new Map<string, string>();
  const replacedPartsBy = new Map<string, string[]>();
  const unreadNow = new Map<string, StoredContentUnreadNow>();
  for (const item of ledger.items.values()) {
    if (item.kind !== "owner_rule") continue;
    const { state, profile } = await planningProfile(storage, ledger, item.itemId).catch(
      (error: unknown) => {
        if (!(error instanceof StoredContentUnreadNow)) throw error;
        unreadNow.set(item.itemId, error);
        return { state: "unreadable", profile: null };
      },
    );
    const profileVersion = contentVersion(ledger, knowledgeRuleProfileItemId(item.itemId));
    if (state !== "active") outOfForce.set(item.itemId, `${state}@${profileVersion}`);
    if (state === "superseded" || state === "retired") continue;
    const text = new TextDecoder().decode(await readKnowledgeContent(storage, item.contentHash));
    replaceable.set(item.itemId, text);
    if (state === "active") active.add(item.itemId);
    if (profile === null) continue;
    // As delivery says it: a part whose later rule is out of force holds again.
    const now = await knowledgeRulePartsNow(storage, ledger, profile, text);
    const partsNote = knowledgeRulePartsNote(now);
    partsNotes.set(item.itemId, partsNote);
    if (state === "active" && partsNote !== "")
      partsOver.set(item.itemId, `parts@${profileVersion}`);
    replacedPartsBy.set(
      item.itemId,
      [...new Set((now.replacedParts ?? []).map(({ by }) => generatedRulePath(by)))].sort(),
    );
    for (const { by } of profile.replacedParts ?? []) {
      const older = partlyReplacedBy.get(by) ?? new Set<string>();
      partlyReplacedBy.set(by, older.add(generatedRulePath(item.itemId)));
    }
    if (profile.heldKept !== undefined && profile.heldKept.length > 0)
      heldKept.set(item.itemId, keptForCurrentText(ledger, item.itemId, profile.heldKept));
  }
  const read = (path: string) => {
    const ruleId = generatedRuleIdOf(path);
    return ruleId === undefined ? undefined : replaceable.get(ruleId);
  };
  /** The rule's ID; throws for one whose profile did not open now, as its state is not known. */
  const stateKnown = (path: string): string => {
    const ruleId = generatedRuleIdOf(path) ?? "";
    const failure = unreadNow.get(ruleId);
    if (failure !== undefined) throw failure;
    return ruleId;
  };
  return {
    readRule: async (path) => read(path) ?? null,
    readTarget: async (path) => (active.has(stateKnown(path)) ? (read(path) ?? null) : null),
    inactiveRuleIds: new Set(outOfForce.keys()),
    rulesOfUnknownState: [...unreadNow.keys()].map(generatedRulePath).sort(),
    readTargetState: async (path) => outOfForce.get(stateKnown(path)) ?? null,
    rules: [...replaceable].map(([ruleId, content]) => ({
      path: generatedRulePath(ruleId),
      content,
      // The version its text became current in, so the catalog quotes the newest rules first.
      version: contentVersion(ledger, ruleId),
    })),
    heldKept,
    partlyReplacedBy: (ruleId) => [...(partlyReplacedBy.get(ruleId) ?? [])].sort(),
    partsNote: (path) => partsNotes.get(generatedRuleIdOf(path) ?? "") ?? "",
    partsOver: (path) => partsOver.get(stateKnown(path)) ?? null,
    replacedPartsBy: (path) => replacedPartsBy.get(generatedRuleIdOf(path) ?? "") ?? [],
  };
}

/** The catalog, with what it could not know of the rules it lists. */
export interface StoreAwareInstructionCatalog extends DurableInstructionCatalogInspection {
  /** The listed store rules that may be out of force, since their profile did not open. */
  rulesOfUnknownState: readonly string[];
}

/**
 * The canonical-instruction catalog capture and grounding see: the repository's instruction files,
 * and, once the store holds the owner rules, the store's rules in force instead of the rule folder.
 * Without them capture cannot tell that a statement replaces a stored rule, and only adds.
 */
export async function inspectStoreAwareInstructionCatalog(
  repositoryRoot: string,
  prepared?: { policy: RepositoryKnowledgePolicy; scan: RepositoryKnowledgeScan },
): Promise<StoreAwareInstructionCatalog> {
  const scanned = prepared ?? (await scanConfiguredRepositoryKnowledge(repositoryRoot));
  const store = await readStoreInstructionPlanning(repositoryRoot);
  const catalog = await inspectDurableInstructionCatalog({
    ...scanned,
    ...(store === null
      ? {}
      : {
          ownerRules: store.rules.map((rule) => ({
            ...rule,
            partsNote: store.partsNote(rule.path),
          })),
        }),
  });
  return { ...catalog, rulesOfUnknownState: store?.rulesOfUnknownState ?? [] };
}

/** The same snapshot for a checkout, opening and closing its store. */
export function readStoreInstructionPlanning(
  repositoryRoot: string,
): Promise<StoreInstructionPlanning | null> {
  return withKnowledgeStoreAt(repositoryRoot, storeInstructionPlanning);
}
