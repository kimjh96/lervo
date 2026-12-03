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
  knowledgeRuleTitle,
  loadRepositoryKnowledgeAuthority,
} from "@lervo/repository-knowledge";
import { readKnowledgeContent } from "@lervo/repository-knowledge-runtime";

import type { LearnedNoticeEntry, LearnedStoreUnread } from "./learned-notice-state.js";

const PUBLISHED = "knowledge.version.published";
const STATE_CHANGED = "knowledge.rule.state_changed";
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

/** Rule events newer than the cursor, newest first; a first run looks back 24 hours. */
function newRuleEvents(
  listNewestFirst: NewestFirst,
  shownThrough: number | null,
  now: Date,
): RuleEvent[] {
  const since = now.getTime() - FIRST_RUN_WINDOW_MS;
  const events: RuleEvent[] = [];
  let beforeSeq: number | undefined;
  for (;;) {
    const batch = listNewestFirst({
      types: [PUBLISHED, STATE_CHANGED],
      limit: PAGE,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    for (const event of batch) {
      const payload = event.payload as Record<string, unknown>;
      const version = payload.version;
      if (typeof version !== "number") continue;
      // A version is written with its events in one transaction, so order by sequence is order
      // by version, and the first event at or before the cursor ends the read.
      if (shownThrough !== null ? version <= shownThrough : Date.parse(event.occurredAt) < since)
        return events;
      events.push({ version, type: event.type, payload });
      if (events.length >= MAXIMUM_EVENTS) return events;
    }
    if (batch.length < PAGE) return events;
    beforeSeq = batch.at(-1)!.seq;
  }
}

async function ruleTitle(
  storage: KnowledgeStoreStorage,
  contentHash: unknown,
): Promise<string | null> {
  if (typeof contentHash !== "string") return null;
  const text = await readKnowledgeContent(storage, contentHash).then(
    (bytes) => new TextDecoder().decode(bytes),
    () => null,
  );
  return text === null ? null : (knowledgeRuleTitle(text)?.slice(0, 80) ?? null);
}

/** What one version did to owner rules: rules it stated, retired, imported, and replaced. */
interface VersionRules {
  stated: Map<string, unknown>;
  retired: string[];
  imported: Set<string>;
  replaced: Map<string, string[]>;
}

function byVersion(events: RuleEvent[]): Map<number, VersionRules> {
  const versions = new Map<number, VersionRules>();
  for (const { version, type, payload } of events) {
    let rules = versions.get(version);
    if (rules === undefined) {
      rules = { stated: new Map(), retired: [], imported: new Set(), replaced: new Map() };
      versions.set(version, rules);
    }
    if (type === PUBLISHED) {
      for (const change of (payload.itemChanges as Record<string, unknown>[] | undefined) ?? [])
        if (
          change.kind === "owner_rule" &&
          (change.change === "added" || change.change === "changed") &&
          typeof change.itemId === "string" &&
          RULE_ID.test(change.itemId)
        )
          rules.stated.set(change.itemId, change.contentHash);
      continue;
    }
    const ruleId = payload.ruleId;
    if (typeof ruleId !== "string" || !RULE_ID.test(ruleId)) continue;
    // An import carries a rule the repository already held, and its commits reported it then.
    if (payload.reason === "imported") rules.imported.add(ruleId);
    else if (payload.toState === "retired") rules.retired.push(ruleId);
    else if (payload.toState === "active" && !rules.stated.has(ruleId))
      rules.stated.set(ruleId, undefined);
    else if (payload.toState === "superseded" && typeof payload.supersededBy === "string")
      rules.replaced.set(payload.supersededBy, [
        ...(rules.replaced.get(payload.supersededBy) ?? []),
        storeRulePath(ruleId),
      ]);
  }
  return versions;
}

/** Each rule's latest change after the cursor: stored (or back in force) or retired. */
async function ruleEntries(
  storage: KnowledgeStoreStorage,
  events: RuleEvent[],
): Promise<{ entries: LearnedNoticeEntry[]; through?: number }> {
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
      });
    }
    for (const [ruleId, contentHash] of rules.stated) {
      if (seen.has(ruleId) || rules.imported.has(ruleId)) continue;
      seen.add(ruleId);
      through ??= version;
      const replaced = rules.replaced.get(ruleId) ?? [];
      entries.push({
        kind: "owner_rule",
        path: storeRulePath(ruleId),
        title: await ruleTitle(storage, contentHash),
        links: [],
        ...(replaced.length > 0 ? { replaced: replaced.sort() } : {}),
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
    authority = await loadRepositoryKnowledgeAuthority(input.root);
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
