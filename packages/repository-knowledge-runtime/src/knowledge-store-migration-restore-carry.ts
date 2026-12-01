// What a knowledge store restore gives the repository back from the store (migration.md
// "Rollback"): each owner rule the store changed since apply, as its text with the lifecycle the
// store delivers it under written into its frontmatter, and each learned skill. Every other item
// the store changed since apply is reported, never dropped without a word.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  currentKnowledgeRuleProfile,
  knowledgeItemHashAt,
  knowledgeRuleProfile,
  knowledgeRuleProfileItemId,
  knowledgeRuleTextWithLifecycle,
  knowledgeSkillSummary,
  parseKnowledgeRuleProfile,
  sha256,
  type KnowledgeStoreLedger,
  type KnowledgeStoreMigrationPlan,
} from "@lervo/repository-knowledge";

import { readKnowledgeContent } from "./knowledge-store.js";

const RULE_DIRECTORY = "docs/instructions/generated";
const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const SKILL_LINKS = ".claude/skills/";
const SYMLINK_MODE = "120000";

/** Why an item the store changed since apply does not go back into the repository. */
export type KnowledgeRestoreNotCarriedReason =
  /** A kind the repository regenerates or never held as a file, such as a document proposal. */
  | "kind_not_carried"
  /** The rule's frontmatter cannot hold its lifecycle; its text goes back as the store holds it. */
  | "rule_lifecycle_unwritable"
  /** The stored profile cannot be read, so its lifecycle is unknown; the text goes back. */
  | "rule_profile_unreadable"
  /** A skill without a readable name has no repository path. */
  | "skill_unnamed"
  /** The store removed an item the plan did not move, so the repository path is unknown. */
  | "path_unknown"
  /**
   * The store removed an item that came from a publication pull request. That pull request still
   * holds it, so merging it after restore reopens it brings the item back.
   */
  | "in_publication_pull_request";

export interface KnowledgeRestoreNotCarried {
  itemId: string;
  kind: string;
  reason: KnowledgeRestoreNotCarriedReason;
}

export interface KnowledgeRestoreCarry {
  /** Owner rules whose repository file changes: new or edited text, or a changed lifecycle. */
  ruleIds: string[];
  /** Learned skill names whose repository file changes. */
  skills: string[];
  /** What changes from the repository at apply: the restore pull request's own changes. */
  write: Map<string, { bytes: Uint8Array; mode: string }>;
  remove: string[];
  /**
   * The state the base branch must reach at every path of a rule or skill the store touched since
   * apply: these bytes, or `null` for no file. It also covers what a carried change undoes, such as
   * a rule added and removed again, or a lifecycle changed and changed back, so a restore branch
   * built before such a change is found to hold too much.
   */
  expected: Map<string, KnowledgeRestoreFile | null>;
  notCarried: KnowledgeRestoreNotCarried[];
}

export interface KnowledgeRestoreFile {
  bytes: Uint8Array;
  mode: string;
}

function profileRuleId(profileItemId: string): string {
  return `rule_${profileItemId.slice("profile_".length)}`;
}

/** The rule file the repository should hold now, or a reason it cannot hold all of it. */
async function ruleFile(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  ruleId: string,
  textHash: string,
): Promise<{ bytes: Uint8Array; problem: KnowledgeRestoreNotCarriedReason | null }> {
  const raw = await readKnowledgeContent(storage, textHash);
  const text = new TextDecoder("utf8").decode(raw);
  const fromText = knowledgeRuleProfile(ruleId, text, textHash);
  if (fromText === null) return { bytes: raw, problem: null };
  const profileItem = ledger.items.get(knowledgeRuleProfileItemId(ruleId));
  const stored =
    profileItem === undefined
      ? null
      : await readKnowledgeContent(storage, profileItem.contentHash).then(
          parseKnowledgeRuleProfile,
          () => null,
        );
  if (profileItem !== undefined && stored === null)
    return { bytes: raw, problem: "rule_profile_unreadable" };
  const lifecycle = currentKnowledgeRuleProfile(fromText, stored);
  const written = knowledgeRuleTextWithLifecycle(ruleId, text, lifecycle);
  return written === null
    ? { bytes: raw, problem: "rule_lifecycle_unwritable" }
    : { bytes: new TextEncoder().encode(written), problem: null };
}

/** Every valid name a skill's text had in the versions after `appliedVersion`. */
async function namesSinceApply(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  skillId: string,
  appliedVersion: number,
): Promise<string[]> {
  const names = new Set<string>();
  for (const entry of ledger.history.get(skillId) ?? []) {
    if (entry.version <= appliedVersion || entry.contentHash === null) continue;
    const text = new TextDecoder("utf8").decode(
      await readKnowledgeContent(storage, entry.contentHash),
    );
    const name = knowledgeSkillSummary(text)?.name;
    if (name !== undefined && SKILL_NAME.test(name)) names.add(name);
  }
  return [...names];
}

/**
 * Everything the store changed after version `appliedVersion` that the repository must get back,
 * compared with what the repository held at apply. A rule whose lifecycle the store changed and
 * changed back, or a skill rewritten to its applied bytes, changes nothing.
 */
export async function knowledgeChangedSinceApply(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  plan: KnowledgeStoreMigrationPlan,
  appliedVersion: number,
): Promise<KnowledgeRestoreCarry> {
  const changes = ledger.versions.slice(appliedVersion).flatMap((version) => version.itemChanges);
  const ruleIds = new Set<string>();
  const skillIds = new Set<string>();
  const others = new Map<string, string>();
  for (const change of changes) {
    if (change.kind === "owner_rule") ruleIds.add(change.itemId);
    else if (change.kind === "rule_profile") ruleIds.add(profileRuleId(change.itemId));
    else if (change.kind === "learned_skill") skillIds.add(change.itemId);
    else others.set(change.itemId, change.kind);
  }
  const planned = new Map(plan.items.map((item) => [item.itemId, item]));
  const carry: KnowledgeRestoreCarry = {
    ruleIds: [],
    skills: [],
    write: new Map(),
    remove: [],
    expected: new Map(),
    notCarried: [],
  };
  const fromPublication = (itemId: string) =>
    planned.get(itemId)?.from.source === "publication_pull_request";
  // Only a path on the base branch can be removed; restore reopens the publication pull requests.
  const removeItem = (itemId: string, kind: string): string | null => {
    const item = planned.get(itemId);
    const reason =
      item === undefined
        ? "path_unknown"
        : item.from.source === "base_tree"
          ? null
          : "in_publication_pull_request";
    if (reason !== null) {
      carry.notCarried.push({ itemId, kind, reason });
      return null;
    }
    carry.remove.push(item!.path, ...item!.companions);
    return item!.path;
  };
  // Nothing at a removed item's paths; a publication pull request's own path is not the base's.
  const expectAbsent = (...paths: string[]) => {
    for (const path of paths) carry.expected.set(path, null);
  };

  for (const ruleId of [...ruleIds].sort()) {
    const now = ledger.items.get(ruleId);
    const atApply = knowledgeItemHashAt(ledger, ruleId, appliedVersion);
    const path = `${RULE_DIRECTORY}/${ruleId}.md`;
    if (now === undefined || now.kind !== "owner_rule") {
      expectAbsent(path);
      if (atApply !== null && removeItem(ruleId, "owner_rule") !== null) carry.ruleIds.push(ruleId);
      continue;
    }
    const file = await ruleFile(storage, ledger, ruleId, now.contentHash);
    if (file.problem !== null)
      carry.notCarried.push({ itemId: ruleId, kind: "owner_rule", reason: file.problem });
    // The repository held the rule's applied text as its file, so equal bytes change nothing; a
    // publication pull request's rule at its applied bytes stays that pull request's.
    const unchanged = sha256(file.bytes) === atApply;
    if (unchanged && fromPublication(ruleId)) expectAbsent(path);
    else carry.expected.set(path, { bytes: file.bytes, mode: "100644" });
    if (unchanged) continue;
    carry.write.set(path, { bytes: file.bytes, mode: "100644" });
    carry.ruleIds.push(ruleId);
  }

  // A repository whose moved skills had `.claude/skills` links gets one for a new skill too.
  const linksSkills = plan.items.some((item) =>
    item.companions.some((path) => path.startsWith(SKILL_LINKS)),
  );
  const skillPaths = (name: string) => [
    `.agents/skills/${name}/SKILL.md`,
    ...(linksSkills ? [`${SKILL_LINKS}${name}`] : []),
  ];
  for (const skillId of [...skillIds].sort()) {
    const now = ledger.items.get(skillId);
    const atApply = knowledgeItemHashAt(ledger, skillId, appliedVersion);
    const item = planned.get(skillId);
    // A skill new since apply took the path of each name it had; none of them stays but the last.
    if (item === undefined)
      for (const name of await namesSinceApply(storage, ledger, skillId, appliedVersion))
        expectAbsent(...skillPaths(name));
    if (now === undefined) {
      if (item !== undefined)
        // A publication pull request's skill keeps its base-branch link too: restore reopens that
        // pull request, which brings the skill back, and a link alone would dangle until then.
        expectAbsent(...(item.from.source === "base_tree" ? [item.path, ...item.companions] : []));
      if (atApply === null) continue;
      const path = removeItem(skillId, "learned_skill");
      if (path !== null) carry.skills.push(path.split("/")[2]!);
      continue;
    }
    const bytes = await readKnowledgeContent(storage, now.contentHash);
    const stated = knowledgeSkillSummary(new TextDecoder("utf8").decode(bytes))?.name;
    const name = stated !== undefined && SKILL_NAME.test(stated) ? stated : null;
    // A moved skill goes back to the path it moved from, even if the store renamed it, so the
    // repository never holds two copies; only a skill new since apply takes its name's path.
    if (item === undefined && name === null) {
      carry.notCarried.push({ itemId: skillId, kind: "learned_skill", reason: "skill_unnamed" });
      continue;
    }
    const files = new Map<string, KnowledgeRestoreFile>([
      [item?.path ?? `.agents/skills/${name}/SKILL.md`, { bytes, mode: "100644" }],
    ]);
    if (linksSkills && item === undefined)
      files.set(`${SKILL_LINKS}${name}`, {
        bytes: new TextEncoder().encode(`../../.agents/skills/${name}`),
        mode: SYMLINK_MODE,
      });
    const unchanged = now.contentHash === atApply;
    for (const [path, file] of files)
      if (unchanged && fromPublication(skillId)) expectAbsent(path);
      else carry.expected.set(path, file);
    if (unchanged) continue;
    for (const [path, file] of files) carry.write.set(path, file);
    carry.skills.push(name ?? item!.path.split("/")[2]!);
  }

  for (const [itemId, kind] of [...others].sort(([left], [right]) => (left < right ? -1 : 1)))
    if (
      (ledger.items.get(itemId)?.contentHash ?? null) !==
      knowledgeItemHashAt(ledger, itemId, appliedVersion)
    )
      carry.notCarried.push({ itemId, kind, reason: "kind_not_carried" });
  return carry;
}
