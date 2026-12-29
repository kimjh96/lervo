// ADR-0549 under store authority (ADR-0687): an owner rule the knowledge store holds makes no Git
// commit, so the learned notice reads the store's rule events beside the commits. The store is
// read only when the repository says its knowledge is there; a repository that holds its own
// rules is reported from its commits alone, as before.
import {
  openReadOnlyKnowledgeStoreStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import {
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  knowledgeRuleInForce,
  knowledgeRuleProfileItemId,
  knowledgeRuleTitle,
} from "@lervo/repository-knowledge";
import { readKnowledgeContent, readKnowledgeStore } from "@lervo/repository-knowledge-runtime";

import { hostKnowledgeAuthority } from "./knowledge-host-authority.js";
import { learnedRuleProfileChange, publishedRuleProfile } from "./learned-notice-rule-profile.js";
import {
  MAXIMUM_TITLE_CHARACTERS,
  type LearnedNoticeEntry,
  type LearnedStoreUnread,
} from "./learned-notice-state.js";

const PUBLISHED = "knowledge.version.published";
const STATE_CHANGED = "knowledge.rule.state_changed";
const WEIGHT_CHANGED = "knowledge.rule.weight_changed";
const PAGE = 200;
/** Rule events read per notice; a longer unseen history is reported from its newest events. */
const MAXIMUM_EVENTS = 4_000;
const FIRST_RUN_WINDOW_MS = 86_400_000;
const RULE_ID = /^rule_[a-f0-9]{24}$/u;

export type LearnedStoreRules =
  /** The repository holds its own rules; its commits report them. */
  | { status: "repository" }
  | { status: "unread"; reason: LearnedStoreUnread }
  | {
      status: "read";
      /** Newest first, one per rule: its latest change in the range. */
      entries: LearnedNoticeEntry[];
      /** The newest store version an entry reports; absent when none is new. */
      through?: number;
    };

interface RuleEvent {
  version: number;
  type: string;
  payload: Record<string, unknown>;
}

export function storeRulePath(ruleId: string): string {
  return `${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/${ruleId}.md`;
}

type NewestFirst = NonNullable<KnowledgeStoreStorage["events"]["listNewestFirst"]>;

/**
 * Rule events of versions newer than the cursor, newest first; a first run looks back 24 hours.
 * Only a published version ends the read: an event a later repair recorded for an older version
 * sits after newer versions, so it is skipped, never taken as the cursor.
 */
export function newRuleEvents(
  listNewestFirst: NewestFirst,
  shownThrough: number | null,
  now: Date,
): RuleEvent[] {
  const since = now.getTime() - FIRST_RUN_WINDOW_MS;
  const events: RuleEvent[] = [];
  const newer = (floor: number | null) =>
    floor === null ? events : events.filter((event) => event.version > floor);
  let beforeSeq: number | undefined;
  for (;;) {
    const batch = listNewestFirst({
      types: [PUBLISHED, STATE_CHANGED, WEIGHT_CHANGED],
      limit: PAGE,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    for (const event of batch) {
      const payload = event.payload as Record<string, unknown>;
      const version = payload.version;
      if (typeof version !== "number") continue;
      if (
        event.type === PUBLISHED &&
        (shownThrough !== null ? version <= shownThrough : Date.parse(event.occurredAt) < since)
      )
        return newer(shownThrough ?? version);
      events.push({ version, type: event.type, payload });
      if (events.length >= MAXIMUM_EVENTS) return newer(shownThrough);
    }
    if (batch.length < PAGE) return newer(shownThrough);
    beforeSeq = batch.at(-1)!.seq;
  }
}

/** The rule's title; null for a version that published no text, or a text that names none. */
async function ruleTitle(
  storage: KnowledgeStoreStorage,
  contentHash: unknown,
): Promise<Pick<LearnedNoticeEntry, "title" | "textUnread">> {
  if (typeof contentHash !== "string") return { title: null };
  return readKnowledgeContent(storage, contentHash).then(
    (bytes) => ({
      title:
        knowledgeRuleTitle(new TextDecoder().decode(bytes))?.slice(0, MAXIMUM_TITLE_CHARACTERS) ??
        null,
    }),
    () => ({ title: null, textUnread: true }),
  );
}

/** What one version did to owner rules: rules it stated, retired, and replaced. */
interface VersionRules {
  /** Rule text the version published, by rule, with the profile items it published. */
  texts: Map<string, unknown>;
  /** Profile items the version published, with the content each holds now. */
  profiles: Map<string, string>;
  /** Rules whose state or weight the version changed; their profile is no scope decision. */
  lifecycle: Set<string>;
  /** Rules an owner statement changed the state or weight of, or a restore returned. */
  statements: Set<string>;
  restored: Set<string>;
  imported: Set<string>;
  retired: string[];
  /** Rules Lervo retired since what they ask for has ended (ADR-1068). */
  ended: Set<string>;
  /** Rules Lervo superseded, by rule, with the rule that took the place of each. */
  superseded: Map<string, string>;
  replaced: Map<string, string[]>;
}

function emptyVersion(): VersionRules {
  return {
    texts: new Map(),
    profiles: new Map(),
    lifecycle: new Set(),
    statements: new Set(),
    restored: new Set(),
    imported: new Set(),
    retired: [],
    ended: new Set(),
    superseded: new Map(),
    replaced: new Map(),
  };
}

function readPublished(rules: VersionRules, payload: Record<string, unknown>): void {
  for (const change of (payload.itemChanges as Record<string, unknown>[] | undefined) ?? []) {
    if (change.change !== "added" && change.change !== "changed") continue;
    if (typeof change.itemId !== "string") continue;
    if (change.kind === "owner_rule" && RULE_ID.test(change.itemId))
      rules.texts.set(change.itemId, change.contentHash);
    if (change.kind === "rule_profile" && typeof change.contentHash === "string")
      rules.profiles.set(change.itemId, change.contentHash);
  }
}

function readStateChange(rules: VersionRules, payload: Record<string, unknown>): void {
  const ruleId = payload.ruleId;
  if (typeof ruleId !== "string" || !RULE_ID.test(ruleId)) return;
  rules.lifecycle.add(ruleId);
  if (payload.reason === "imported") rules.imported.add(ruleId);
  if (payload.by === "owner" && payload.reason === "stated") rules.statements.add(ruleId);
  if (payload.toState === "active" && payload.reason === "restored") rules.restored.add(ruleId);
  if (payload.toState === "retired") rules.retired.push(ruleId);
  if (payload.toState === "retired" && payload.reason === "ended") rules.ended.add(ruleId);
  if (payload.toState !== "superseded" || typeof payload.supersededBy !== "string") return;
  // A merge of rules that say the same leaves what the owner asked for as it was.
  if (payload.by === "lervo" && payload.reason === "newer_statement")
    rules.superseded.set(ruleId, payload.supersededBy);
  rules.replaced.set(payload.supersededBy, [
    ...(rules.replaced.get(payload.supersededBy) ?? []),
    storeRulePath(ruleId),
  ]);
}

function byVersion(events: RuleEvent[]): Map<number, VersionRules> {
  const versions = new Map<number, VersionRules>();
  for (const { version, type, payload } of events) {
    const rules = versions.get(version) ?? emptyVersion();
    versions.set(version, rules);
    if (type === PUBLISHED) readPublished(rules, payload);
    else readStateChange(rules, payload);
  }
  return versions;
}

/**
 * The rules an owner stated in one version. An owner statement publishes the rule's text and its
 * profile together. A migration import does too, but names itself with `reason: imported`; an
 * import that keeps an existing profile, a bundle import, and a merge publish the text without
 * the profile, so none of them reads as a new statement.
 */
function statedRules(rules: VersionRules): Map<string, unknown> {
  const stated = new Map<string, unknown>();
  for (const [ruleId, contentHash] of rules.texts)
    if (
      !rules.imported.has(ruleId) &&
      (rules.statements.has(ruleId) || rules.profiles.has(knowledgeRuleProfileItemId(ruleId)))
    )
      stated.set(ruleId, contentHash);
  // A restore returns a rule to force without new text.
  for (const ruleId of rules.restored) if (!stated.has(ruleId)) stated.set(ruleId, undefined);
  return stated;
}

/**
 * Whether the version changed the listed rule `olderId` and left it in force. The statement's list
 * also names rules it replaced in part before: this version did not touch some of them and ended
 * others. A profile that cannot be read stays named, as the statement's own list has it.
 */
async function changedInForce(
  storage: KnowledgeStoreStorage,
  rules: VersionRules,
  olderId: string,
): Promise<boolean> {
  const profileHash = rules.profiles.get(knowledgeRuleProfileItemId(olderId));
  if (profileHash === undefined) return false;
  const older = await publishedRuleProfile(storage, profileHash);
  return older === null || knowledgeRuleInForce(older.state);
}

/**
 * What the owner's statement did to the rules beside it, as the profile its version published
 * records it: the held rules it left in force, with why (ADR-0782), and the rules it replaced only
 * in part, whose profiles that version published too (ADR-1063). A profile from a writer before
 * those fields records none, which reads as nothing kept, never as a kept rule without a reason.
 * One that cannot be read is said, since what it records is then unknown.
 */
async function besideStatement(
  storage: KnowledgeStoreStorage,
  rules: VersionRules,
  ruleId: string,
): Promise<
  Pick<LearnedNoticeEntry, "kept" | "keptReasons" | "partlyReplaced" | "returned" | "profileUnread">
> {
  const profileHash = rules.profiles.get(knowledgeRuleProfileItemId(ruleId));
  if (profileHash === undefined) return {};
  const profile = await publishedRuleProfile(storage, profileHash);
  if (profile === null) return { profileUnread: true };
  const kept = profile.heldKept ?? [];
  const partly: string[] = [];
  for (const olderId of profile.partlyReplaces ?? [])
    if (await changedInForce(storage, rules, olderId)) partly.push(olderId);
  const returned = [...new Set((profile.returnedParts ?? []).map((entry) => entry.ruleId))].sort();
  return {
    ...(returned.length === 0 ? {} : { returned }),
    ...(partly.length === 0 ? {} : { partlyReplaced: partly.map(storeRulePath).sort() }),
    ...(kept.length === 0
      ? {}
      : {
          kept: kept.map((entry) => entry.ruleId),
          keptReasons: Object.fromEntries(kept.map((entry) => [entry.ruleId, entry.reason])),
        }),
  };
}

/** The older rules with sentences that hold again since `by` took the place of the rule `ended`. */
async function returnedBy(
  storage: KnowledgeStoreStorage,
  rules: VersionRules,
  ended: string,
  by: string,
): Promise<Pick<LearnedNoticeEntry, "returned" | "profileUnread">> {
  const profileHash = rules.profiles.get(knowledgeRuleProfileItemId(by));
  if (profileHash === undefined) return {};
  const profile = await publishedRuleProfile(storage, profileHash);
  if (profile === null) return { profileUnread: true };
  const returned = (profile.returnedParts ?? [])
    .filter((entry) => entry.by === ended)
    .map((entry) => entry.ruleId);
  return returned.length === 0 ? {} : { returned: [...new Set(returned)].sort() };
}

/** Each rule's latest change after the cursor: stored (or back in force), ended, or scoped. */
async function ruleEntries(
  storage: KnowledgeStoreStorage,
  events: RuleEvent[],
): Promise<{ entries: LearnedNoticeEntry[]; through?: number }> {
  const ledger = readKnowledgeStore(storage);
  const ruleOfProfile = new Map(
    [...ledger.items.values()]
      .filter((item) => item.kind === "owner_rule")
      .map((item) => [knowledgeRuleProfileItemId(item.itemId), item.itemId]),
  );
  const seen = new Set<string>();
  const entries: LearnedNoticeEntry[] = [];
  let through: number | undefined;
  const versions = [...byVersion(events).entries()].sort(([left], [right]) => right - left);
  for (const [version, rules] of versions) {
    for (const ruleId of rules.retired) {
      if (seen.has(ruleId)) continue;
      seen.add(ruleId);
      through ??= version;
      entries.push({
        kind: "owner_rule",
        path: storeRulePath(ruleId),
        title: null,
        links: [],
        retired: true,
        ...(rules.ended.has(ruleId) ? { review: { outcome: "ended" as const } } : {}),
      });
    }
    const stated = statedRules(rules);
    // A rule replaced by one this version did not state was found by the review of standing rules.
    for (const [ruleId, by] of rules.superseded) {
      if (seen.has(ruleId) || stated.has(by)) continue;
      seen.add(ruleId);
      through ??= version;
      entries.push({
        kind: "owner_rule",
        path: storeRulePath(ruleId),
        title: null,
        links: [],
        review: { outcome: "replaced", by },
        ...(await returnedBy(storage, rules, ruleId, by)),
      });
    }
    // A rule replaced in part got its profile from the statement, so it is no scope decision.
    const inPart = new Set<string>();
    for (const [ruleId, contentHash] of stated) {
      if (seen.has(ruleId) || rules.imported.has(ruleId)) continue;
      seen.add(ruleId);
      through ??= version;
      const replaced = rules.replaced.get(ruleId) ?? [];
      // Only a statement records what it did; a restore carries an earlier statement's lists.
      const beside = contentHash === undefined ? {} : await besideStatement(storage, rules, ruleId);
      for (const path of beside.partlyReplaced ?? []) inPart.add(path);
      entries.push({
        kind: "owner_rule",
        path: storeRulePath(ruleId),
        ...(await ruleTitle(storage, contentHash)),
        links: [],
        ...(replaced.length > 0 ? { replaced: replaced.sort() } : {}),
        ...beside,
      });
    }
    for (const [profileId, contentHash] of rules.profiles) {
      const ruleId = ruleOfProfile.get(profileId);
      if (ruleId === undefined || seen.has(ruleId) || rules.texts.has(ruleId)) continue;
      if (rules.lifecycle.has(ruleId) || inPart.has(storeRulePath(ruleId))) continue;
      const change = await learnedRuleProfileChange(storage, ledger, {
        ruleId,
        version,
        contentHash,
      });
      if (change === null) continue;
      seen.add(ruleId);
      through ??= version;
      entries.push({
        kind: "owner_rule",
        path: storeRulePath(ruleId),
        title: null,
        links: [],
        ...change,
      });
    }
  }
  return { entries, ...(through === undefined ? {} : { through }) };
}

/**
 * The owner rules the store stated or retired after `shownThrough`, a store version. A store that
 * cannot be read is reported as unread, never as an empty range (rule_71ba2fb3).
 */
export async function readLearnedStoreRules(input: {
  root: string;
  shownThrough: number | null;
  now: Date;
}): Promise<LearnedStoreRules> {
  let authority: "repository" | "store";
  try {
    // The store's own record decides; a checkout behind its base may keep an old policy.
    ({ authority } = await hostKnowledgeAuthority(input.root));
  } catch {
    return { status: "unread", reason: "policy_unreadable" };
  }
  if (authority === "repository") return { status: "repository" };
  let storage: KnowledgeStoreStorage;
  try {
    storage = await openReadOnlyKnowledgeStoreStorage(input.root);
  } catch {
    return { status: "unread", reason: "store_unreadable" };
  }
  try {
    // The host store is SQLite, which reads newest first; a store that cannot is not read.
    const listNewestFirst = storage.events.listNewestFirst?.bind(storage.events);
    if (listNewestFirst === undefined) return { status: "unread", reason: "store_unreadable" };
    const events = newRuleEvents(listNewestFirst, input.shownThrough, input.now);
    return { status: "read", ...(await ruleEntries(storage, events)) };
  } catch {
    return { status: "unread", reason: "store_unreadable" };
  } finally {
    await storage.close().catch(() => undefined);
  }
}
