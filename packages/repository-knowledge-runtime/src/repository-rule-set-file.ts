// ADR-0719: the delivery text of the owner rules that apply to every action, built once per rule
// set beside the project's knowledge store, so every hook of every checkout and worktree of the
// project on this host reads one ready file instead of reading the store under a deadline. It is
// a rebuildable projection of the store (invariant 4): a missing or stale file is rebuilt from
// the store, never delivered in part.
import { join } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  buildRepositoryRuleSet,
  type RepositoryRuleSet,
  type RepositoryRuleSetRule,
} from "@lervo/repository-knowledge";

import { readDeliverableKnowledgeRules } from "./knowledge-store-reads.js";
import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";

/** The file beside the store, private to this host's user. */
export const REPOSITORY_RULE_SET_FILE = join("delivery", "repository-rules.json");
/** Bounds the read: a store item is at most 64 KiB, and a set is far below this many items. */
const MAXIMUM_BYTES = 4 * 1024 * 1024;
const PAGE = 500;
/** The store events after which a built set may no longer match the store. */
const CHANGE_EVENTS = ["knowledge.version.published", "knowledge.migration.recorded"] as const;

/** A built set with the store position it was built at. */
export interface RepositoryRuleSetFile extends RepositoryRuleSet {
  /** The store's newest event when the set was read, which a freshness check starts after. */
  seq: number;
  builtAt: string;
}

export function repositoryRuleSetPath(storeDirectory: string): string {
  return join(storeDirectory, REPOSITORY_RULE_SET_FILE);
}

function ruleOf(value: unknown): RepositoryRuleSetRule | null {
  const rule = value as Record<string, unknown> | null;
  if (
    typeof rule?.ruleId !== "string" ||
    typeof rule.contentHash !== "string" ||
    typeof rule.block !== "string" ||
    (rule.everyReply !== undefined && rule.everyReply !== true) ||
    (rule.fixedLanguage !== undefined &&
      (rule.everyReply !== true ||
        typeof rule.fixedLanguage !== "string" ||
        !/^[a-z]{2,3}$/u.test(rule.fixedLanguage)))
  )
    return null;
  // ADR-0729: which rules are placed in `every_reply`, and the language a placed rule fixes.
  return {
    ruleId: rule.ruleId,
    contentHash: rule.contentHash,
    block: rule.block,
    ...(rule.everyReply === true ? { everyReply: true as const } : {}),
    ...(typeof rule.fixedLanguage === "string" ? { fixedLanguage: rule.fixedLanguage } : {}),
  };
}

function setOf(value: unknown): RepositoryRuleSetFile | null {
  const file = value as Record<string, unknown> | null;
  if (
    file?.schemaVersion !== 1 ||
    (file.authority !== "store" && file.authority !== "repository") ||
    typeof file.emptyHost !== "boolean" ||
    !Number.isSafeInteger(file.version) ||
    !Number.isSafeInteger(file.seq) ||
    typeof file.ruleSetDigest !== "string" ||
    typeof file.deliverySetDigest !== "string" ||
    typeof file.builtAt !== "string" ||
    !Array.isArray(file.unreadable) ||
    !file.unreadable.every((ruleId) => typeof ruleId === "string") ||
    !Array.isArray(file.rules)
  )
    return null;
  const rules = file.rules.map(ruleOf);
  if (rules.some((rule) => rule === null)) return null;
  return {
    schemaVersion: 1,
    authority: file.authority,
    emptyHost: file.emptyHost,
    version: file.version as number,
    seq: file.seq as number,
    ruleSetDigest: file.ruleSetDigest,
    deliverySetDigest: file.deliverySetDigest,
    builtAt: file.builtAt,
    unreadable: file.unreadable as string[],
    rules: rules as RepositoryRuleSetRule[],
  };
}

/** The built set beside the store at `storeDirectory`, `absent`, or `invalid` when it does not read. */
export async function readRepositoryRuleSetFile(
  storeDirectory: string,
): Promise<{ status: "absent" | "invalid" } | { status: "read"; set: RepositoryRuleSetFile }> {
  const file = await readPrivateJsonFile(repositoryRuleSetPath(storeDirectory), MAXIMUM_BYTES);
  if (file.status !== "read") return file;
  const set = setOf(file.value);
  return set === null ? { status: "invalid" } : { status: "read", set };
}

/**
 * Whether the store changed the rules since `set` was built: a later version that adds, changes,
 * or removes an owner rule or its lifecycle profile, or a migration that moved the authority.
 * Only the events after the set's position are read, never the whole log.
 */
export function repositoryRuleSetStale(
  storage: Pick<KnowledgeStoreStorage, "events">,
  set: Pick<RepositoryRuleSetFile, "seq">,
): boolean {
  let afterSeq = set.seq;
  for (;;) {
    const page = storage.events.list({ afterSeq, limit: PAGE, types: CHANGE_EVENTS });
    for (const event of page) {
      if (event.type !== "knowledge.version.published") return true;
      const changes = (event.payload as { itemChanges?: readonly { kind?: unknown }[] })
        .itemChanges;
      if (
        !Array.isArray(changes) ||
        changes.some((change) => change.kind === "owner_rule" || change.kind === "rule_profile")
      )
        return true;
    }
    if (page.length < PAGE) return false;
    afterSeq = page.at(-1)!.seq;
  }
}

/**
 * Builds the set from the store as delivery reads it. Under store authority, with a store that has
 * a directory and reports its newest event, it also replaces the file beside the store; while the
 * repository holds its rules they differ per checkout, so the set is built and not kept.
 */
export async function buildRepositoryRuleSetFromStore(
  storage: KnowledgeStoreStorage,
  executionRoot: string,
  now: Date = new Date(),
): Promise<{ set: RepositoryRuleSetFile; written: boolean }> {
  // The position first: a write that lands during the read leaves the file stale, never ahead.
  const seq = storage.events.latestSeq?.() ?? null;
  const rules = await readDeliverableKnowledgeRules(storage, executionRoot);
  const set: RepositoryRuleSetFile = {
    ...buildRepositoryRuleSet(rules, rules.rules),
    seq: seq ?? 0,
    builtAt: now.toISOString(),
  };
  const keep =
    rules.authority === "store" &&
    !rules.emptyHost &&
    rules.unreadable.length === 0 &&
    seq !== null &&
    storage.directory !== undefined;
  if (keep) await writePrivateJsonFile(repositoryRuleSetPath(storage.directory!), set);
  return { set, written: keep };
}

/**
 * After a version that touched owner rules or their profiles, rebuilds the file so hooks read the
 * new set at once. A failure leaves the old file, which the next hook finds stale and rebuilds.
 */
export async function rebuildRepositoryRuleSetAfterWrite(
  storage: KnowledgeStoreStorage,
  itemChanges: readonly { kind: string }[],
): Promise<void> {
  if (storage.directory === undefined) return;
  if (!itemChanges.some((change) => change.kind === "owner_rule" || change.kind === "rule_profile"))
    return;
  // Under store authority no checkout file is read, so no execution root is needed.
  await buildRepositoryRuleSetFromStore(storage, storage.directory).catch(() => undefined);
}
