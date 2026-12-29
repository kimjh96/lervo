import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { resolve } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  acknowledgedKnowledgeDigests,
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  knowledgeAuthority,
  knowledgeDeliverySetDigest,
  loadRepositoryKnowledgeAuthority,
  knowledgeRuleProfile,
  knowledgeRuleProfileItemId,
  knowledgeRuleSetDigest,
  parseKnowledgeRuleProfile,
  withStoredKnowledgeRuleProfile,
  knowledgeRuleTitle,
  knowledgeSkillSummary,
  sha256,
  withCurrentReplacedParts,
  type KnowledgeAuthority,
  type KnowledgeGateDigests,
  type KnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import type { KnowledgeStoreHead } from "./agent-memory-rows-draft.js";
import { readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import { keptRuleProfile } from "./knowledge-rule-kept-profiles.js";
import { currentRuleProfile } from "./knowledge-owner-replacements.js";
import {
  knowledgeRuleRelationsNow,
  type KnowledgeRuleRelations,
} from "./knowledge-rule-relations-now.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";

const RULE_FILE = /^rule_[a-f0-9]{24}\.md$/u;
const MAXIMUM_RULES = 256;
const MAXIMUM_ITEM_BYTES = 64 * 1024;

export interface KnowledgeRuleEntry {
  ruleId: string;
  title: string;
  contentHash: string;
  /** Present when another owner request disagrees with the published text. */
  pendingOwnerChoice: boolean;
}

export interface KnowledgeRuleListing {
  authority: KnowledgeAuthority;
  /** A fresh host: the repository's knowledge is in the store, and this host's store is empty. */
  emptyHost: boolean;
  /** The store version, or `null` while the repository still holds its knowledge. */
  version: number | null;
  manifestDigest: string | null;
  ruleSetDigest: string | null;
  rules: KnowledgeRuleEntry[];
  /** Rule files or items that could not be read, by id; never guessed at. */
  unreadable: string[];
}

export interface KnowledgeSkillEntry {
  itemId: string;
  name: string;
  description: string;
  contentHash: string;
}

async function boundedRead(path: string): Promise<Uint8Array | null> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > MAXIMUM_ITEM_BYTES) return null;
    return await handle.readFile();
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

async function repositoryRuleNames(executionRoot: string): Promise<string[]> {
  try {
    return (await readdir(resolve(executionRoot, GENERATED_DURABLE_INSTRUCTION_DIRECTORY)))
      .filter((name) => RULE_FILE.test(name))
      .sort()
      .slice(0, MAXIMUM_RULES);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/**
 * Whether this host's store is empty for a repository that moved its knowledge to the store: its
 * policy says `store`, and the store never recorded a migration for it (ADR-0687 "A fresh host").
 */
export async function knowledgeStoreEmptyHost(
  storage: KnowledgeStoreStorage,
  executionRoot: string,
): Promise<boolean> {
  const ledger = readKnowledgeStore(storage);
  const repositoryId = storage.manifest.projectId;
  if (knowledgeAuthority(ledger, repositoryId) === "store") return false;
  if ([...ledger.migrations.values()].some((record) => record.repositoryId === repositoryId))
    return false;
  return (
    (await loadRepositoryKnowledgeAuthority(executionRoot).catch(() => "repository")) === "store"
  );
}

/** The owner rules a reader uses now: the repository's files, or the store after migration. */
export async function listKnowledgeRules(
  storage: KnowledgeStoreStorage,
  executionRoot: string,
): Promise<KnowledgeRuleListing> {
  const ledger = readKnowledgeStore(storage);
  const authority = knowledgeAuthority(ledger, storage.manifest.projectId);
  const rules: KnowledgeRuleEntry[] = [];
  const unreadable: string[] = [];
  if (authority === "repository") {
    for (const name of await repositoryRuleNames(executionRoot)) {
      const ruleId = name.slice(0, -".md".length);
      const bytes = await boundedRead(
        resolve(executionRoot, GENERATED_DURABLE_INSTRUCTION_DIRECTORY, name),
      );
      const title = bytes === null ? null : knowledgeRuleTitle(new TextDecoder().decode(bytes));
      if (bytes === null || title === null) unreadable.push(ruleId);
      else rules.push({ ruleId, title, contentHash: sha256(bytes), pendingOwnerChoice: false });
    }
    return {
      authority,
      emptyHost: await knowledgeStoreEmptyHost(storage, executionRoot),
      version: null,
      manifestDigest: null,
      ruleSetDigest: null,
      rules,
      unreadable,
    };
  }
  const items = [...ledger.items.values()]
    .filter((item) => item.kind === "owner_rule")
    .sort((left, right) => (left.itemId < right.itemId ? -1 : 1));
  for (const item of items) {
    // A retired or superseded rule is out of force; its text stays in store history.
    const profile = await readKnowledgeRuleProfile(storage, ledger, item.itemId).catch(() => null);
    if (profile?.state === "retired" || profile?.state === "superseded") continue;
    const title = await readKnowledgeContent(storage, item.contentHash).then(
      (bytes) => knowledgeRuleTitle(new TextDecoder().decode(bytes)),
      () => null,
    );
    if (title === null) unreadable.push(item.itemId);
    else
      rules.push({
        ruleId: item.itemId,
        title,
        contentHash: item.contentHash,
        pendingOwnerChoice: ledger.conflicts.has(item.itemId),
      });
  }
  return {
    authority,
    emptyHost: false,
    version: ledger.version,
    manifestDigest: ledger.manifestDigest,
    ruleSetDigest: ledger.ruleSetDigest,
    rules,
    unreadable,
  };
}

/**
 * One owner rule's full text from the current authority, and, while an owner choice is open,
 * every pending text beside it. `null` when no such rule exists.
 */
export async function readKnowledgeRule(
  storage: KnowledgeStoreStorage,
  executionRoot: string,
  ruleId: string,
): Promise<({ text: string; pending: string[] } & KnowledgeRuleRelations) | null> {
  if (!/^rule_[a-f0-9]{24}$/u.test(ruleId)) return null;
  const ledger = readKnowledgeStore(storage);
  if (knowledgeAuthority(ledger, storage.manifest.projectId) === "repository") {
    const bytes = await boundedRead(
      resolve(executionRoot, GENERATED_DURABLE_INSTRUCTION_DIRECTORY, `${ruleId}.md`),
    );
    return bytes === null ? null : { text: new TextDecoder().decode(bytes), pending: [] };
  }
  const item = ledger.items.get(ruleId);
  if (item === undefined || item.kind !== "owner_rule") return null;
  const decode = async (hash: string) =>
    new TextDecoder().decode(await readKnowledgeContent(storage, hash));
  const pending: string[] = [];
  for (const conflict of ledger.conflicts.get(ruleId) ?? [])
    pending.push(
      conflict.proposedContentHash === null
        ? "(retire this rule)"
        : await decode(conflict.proposedContentHash),
    );
  // Where the rule applies and why, as delivery reads it (rule lifecycle, "Deriving scope").
  const profile = await currentRuleProfile(storage, ledger, ruleId).catch(() => "unread" as const);
  const text = await decode(item.contentHash);
  if (profile === "unread") return { text, pending, profileUnread: true };
  if (profile === null) return { text, pending };
  const relations = await knowledgeRuleRelationsNow(storage, ledger, { ruleId, text, profile });
  return { text, pending, ...relations };
}

/** The owner rules delivery chooses from, with the version and rule set every delivery names. */
export interface DeliverableKnowledgeRules {
  authority: KnowledgeAuthority;
  /**
   * The repository says its knowledge is in the store, and this host's store has never held it:
   * a fresh host, which delivers no owner rules until it imports the store.
   */
  emptyHost: boolean;
  /** The store version; while the repository holds the rules it names the store all the same. */
  version: number;
  /** The digest of the rules' text, which acknowledgements record. */
  ruleSetDigest: string;
  /**
   * The digest of the rules and their lifecycle profiles, which the acknowledgement gate compares
   * (rule lifecycle, "Where the lifecycle is stored"); the rule-set digest while the repository
   * holds the rules, since its rules have no profiles.
   */
  deliverySetDigest: string;
  /** What the session named by `sessionDigest` acknowledged, or null; see `acknowledgedKnowledgeDigests`. */
  acknowledgement: { version: number; digests: KnowledgeGateDigests } | null;
  rules: KnowledgeRuleProfile[];
  /** Rule files or items that could not be read, by id; never guessed at. */
  unreadable: string[];
}

function ruleProfileOf(ruleId: string, bytes: Uint8Array): KnowledgeRuleProfile | null {
  return knowledgeRuleProfile(ruleId, new TextDecoder().decode(bytes), sha256(bytes));
}

/**
 * One owner rule in the store as delivery reads it, from the content hashes of its text and its
 * lifecycle profile at some version: its frontmatter under that profile. Null when it cannot be
 * read. A stored profile that cannot be read makes the rule unreadable too, since its frontmatter
 * could deliver a dormant or superseded rule.
 */
export async function readStoredKnowledgeRule(
  storage: KnowledgeStoreStorage,
  ruleId: string,
  contentHash: string,
  profileHash: string | null,
): Promise<KnowledgeRuleProfile | null> {
  const bytes = await readKnowledgeContent(storage, contentHash).catch(() => null);
  if (bytes === null) return null;
  const profile =
    profileHash === null
      ? null
      : await readKnowledgeContent(storage, profileHash).catch(() => undefined);
  if (profile === undefined) return null;
  return keptRuleProfile({ ruleId, contentHash, profileHash }, () => {
    const rule = ruleProfileOf(ruleId, bytes);
    if (rule === null || profile === null) return rule;
    const stored = parseKnowledgeRuleProfile(profile);
    return stored === null ? null : withStoredKnowledgeRuleProfile(rule, stored);
  });
}

/**
 * Every owner rule of the current authority with its full text, for delivery (ADR-0687, delivery).
 * While the repository holds its rules, delivery reads its rule files through the same selection.
 */
export async function readDeliverableKnowledgeRules(
  storage: KnowledgeStoreStorage,
  executionRoot: string,
  /** The session whose acknowledgement to read, as `sha256(<provider session id>)`. */
  sessionDigest?: string,
): Promise<DeliverableKnowledgeRules> {
  const ledger = readKnowledgeStore(storage);
  const authority = knowledgeAuthority(ledger, storage.manifest.projectId);
  const sources: { ruleId: string; read: () => Promise<KnowledgeRuleProfile | null> }[] =
    authority === "repository"
      ? (await repositoryRuleNames(executionRoot)).map((name) => {
          const ruleId = name.slice(0, -".md".length);
          return {
            ruleId,
            read: async () => {
              const bytes = await boundedRead(
                resolve(executionRoot, GENERATED_DURABLE_INSTRUCTION_DIRECTORY, name),
              );
              return bytes === null ? null : ruleProfileOf(ruleId, bytes);
            },
          };
        })
      : [...ledger.items.values()]
          .filter((item) => item.kind === "owner_rule")
          .sort((left, right) => (left.itemId < right.itemId ? -1 : 1))
          .map((item) => ({
            ruleId: item.itemId,
            read: () =>
              readStoredKnowledgeRule(
                storage,
                item.itemId,
                item.contentHash,
                ledger.items.get(knowledgeRuleProfileItemId(item.itemId))?.contentHash ?? null,
              ),
          }));
  const rules: KnowledgeRuleProfile[] = [];
  const unreadable: string[] = [];
  for (const [index, rule] of (
    await Promise.all(sources.map((source) => source.read()))
  ).entries()) {
    if (rule === null) unreadable.push(sources[index]!.ruleId);
    else rules.push(rule);
  }
  const inForce = withCurrentReplacedParts(rules, unreadable);
  const ruleSetDigest =
    authority === "store"
      ? ledger.ruleSetDigest
      : knowledgeRuleSetDigest(
          rules.map((rule) => ({
            itemId: rule.ruleId,
            kind: "owner_rule" as const,
            contentHash: rule.contentHash,
          })),
        );
  const acknowledged =
    sessionDigest === undefined ? undefined : ledger.acknowledgements.get(sessionDigest);
  const digests = acknowledgedKnowledgeDigests(ledger, authority, acknowledged);
  return {
    authority,
    emptyHost: await knowledgeStoreEmptyHost(storage, executionRoot),
    version: ledger.version,
    ruleSetDigest,
    deliverySetDigest:
      authority === "store" ? knowledgeDeliverySetDigest(ledger.items.values()) : ruleSetDigest,
    acknowledgement:
      digests === null || acknowledged === undefined
        ? null
        : { version: acknowledged.version, digests },
    rules: inForce,
    unreadable,
  };
}

function ledgerHead(storage: KnowledgeStoreStorage) {
  const ledger = readKnowledgeStore(storage);
  const authority = knowledgeAuthority(ledger, storage.manifest.projectId);
  return { authority, ruleSetDigest: ledger.ruleSetDigest };
}

/**
 * The digest of the owner rules `readDeliverableKnowledgeRules` reads, without their text when
 * the store holds them: the ledger keeps that digest. A reader that compares only the digest, as
 * memory's check against canon does on every tool hook, reads no rule bodies (pli_34cf6939). One
 * that needs nothing else of the ledger gives the store's `head`, and none is read (ADR-1116).
 */
export async function readKnowledgeRuleSetDigest(
  storage: KnowledgeStoreStorage,
  executionRoot: string,
  head: Pick<KnowledgeStoreHead, "authority" | "ruleSetDigest"> = ledgerHead(storage),
): Promise<string> {
  return head.authority === "store"
    ? head.ruleSetDigest
    : (await readDeliverableKnowledgeRules(storage, executionRoot)).ruleSetDigest;
}

/** Learned skills in the store; before migration they are still the repository's own files. */
export async function listKnowledgeSkills(storage: KnowledgeStoreStorage): Promise<{
  authority: KnowledgeAuthority;
  skills: KnowledgeSkillEntry[];
}> {
  const ledger = readKnowledgeStore(storage);
  const authority = knowledgeAuthority(ledger, storage.manifest.projectId);
  if (authority === "repository") return { authority, skills: [] };
  const skills: KnowledgeSkillEntry[] = [];
  for (const item of ledger.items.values()) {
    if (item.kind !== "learned_skill") continue;
    const summary = await readKnowledgeContent(storage, item.contentHash).then(
      (bytes) => knowledgeSkillSummary(new TextDecoder().decode(bytes)),
      () => null,
    );
    if (summary !== null)
      skills.push({ itemId: item.itemId, ...summary, contentHash: item.contentHash });
  }
  skills.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  return { authority, skills };
}

/** One learned skill's full text by name; `null` when the store has no such skill. */
export async function readKnowledgeSkill(
  storage: KnowledgeStoreStorage,
  name: string,
): Promise<string | null> {
  const { skills } = await listKnowledgeSkills(storage);
  const skill = skills.find((entry) => entry.name === name);
  return skill === undefined
    ? null
    : new TextDecoder().decode(await readKnowledgeContent(storage, skill.contentHash));
}
