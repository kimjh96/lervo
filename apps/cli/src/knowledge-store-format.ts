import { messageText } from "@lervo/message-catalog";
import {
  restatedOwnerWords,
  type KnowledgeRuleListing,
  type KnowledgeSkillEntry,
  type RuleSource,
} from "@lervo/repository-knowledge-runtime";
import {
  KNOWLEDGE_RULE_SCOPE_GONE,
  KNOWLEDGE_RULE_SCOPE_TRANSIENT_REASONS,
  KNOWLEDGE_RULE_UNSURE_RETRY_DAYS,
  KNOWLEDGE_STORE_EMPTY_HOST_NOTICE,
  knowledgeRuleEnforcementLines,
  knowledgeRuleEveryReply,
  knowledgeRuleInForce,
  knowledgeRuleUnscoped,
  replacedSentencesByRule,
  type KnowledgeRuleScopeAnsweredBy,
  type KnowledgeUseCount,
  type KnowledgeUseMeasurement,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import { formatRuleChecks } from "./knowledge-rule-check-format.js";
import { quotedSentences, returnedPartValues } from "./knowledge-rule-parts-format.js";
import { SCOPE_TAKEN_BACK } from "./knowledge-rule-scope-taken-back.js";

/** Shown wherever this host holds none of a moved repository's knowledge (ADR-0687, "A fresh host"). */
export const EMPTY_KNOWLEDGE_STORE_NOTICE = KNOWLEDGE_STORE_EMPTY_HOST_NOTICE;

/** A repository that moved to the store with no owner rule, as flemo, shiflo, and plen do. */
export const NO_OWNER_RULES_NOTICE = "This repository has no owner rules in the Lervo store.";

function versionLine(listing: KnowledgeRuleListing): string {
  return listing.authority === "repository"
    ? "Lervo knowledge: this repository still holds its owner rules (not migrated to the store)."
    : `Lervo knowledge v${listing.version} (${listing.manifestDigest}); rule set ${listing.ruleSetDigest}.`;
}

export function formatKnowledgeRules(listing: KnowledgeRuleListing): string {
  const lines = [versionLine(listing)];
  if (listing.emptyHost) lines.push(EMPTY_KNOWLEDGE_STORE_NOTICE);
  else if (
    listing.authority === "store" &&
    listing.rules.length === 0 &&
    listing.unreadable.length === 0
  )
    lines.push(NO_OWNER_RULES_NOTICE);
  for (const rule of listing.rules)
    lines.push(
      `  ${rule.ruleId}  ${rule.title}${rule.pendingOwnerChoice ? "  (being replaced by a later owner statement)" : ""}`,
    );
  if (listing.unreadable.length > 0)
    lines.push(`Unreadable, not shown: ${listing.unreadable.join(", ")}`);
  if (listing.rules.length > 0)
    lines.push("Read one in full with `lervo knowledge rules show <rule-id>`.");
  return `${lines.join("\n")}\n`;
}

const RETRY_NOTICE = `Lervo tries again after ${KNOWLEDGE_RULE_UNSURE_RETRY_DAYS} days.`;

/** A derived scope whose proposal named nothing to search for (ADR-1010). */
const LEFT_OUT_UNSEARCHED_NOTICE = `Notice: Lervo had no text to search for, so whether this rule also governs files outside these paths is unknown. ${RETRY_NOTICE}`;

/** When Lervo derives an unsure rule again (rule lifecycle, "Deriving scope"). */
function unsureRetry(reasonIds: readonly string[]): string {
  if (reasonIds.includes(KNOWLEDGE_RULE_SCOPE_GONE))
    return "Its derived files are gone; Lervo derives it again.";
  return reasonIds.every((reason) => KNOWLEDGE_RULE_SCOPE_TRANSIENT_REASONS.includes(reason))
    ? RETRY_NOTICE
    : "Lervo derives it again when the rule or the repository changes.";
}

/**
 * Where a rule applies, the documents it names, and how Lervo decided them (rule lifecycle,
 * "Deriving scope"). An unsure derivation says why, so a rule kept repository-wide is visible.
 */
export function formatRuleScope(ruleId: string, profile: StoredKnowledgeRuleProfile): string {
  const { scope } = profile;
  const where = knowledgeRuleEveryReply(profile)
    ? "every action, and every reply: placed in every_reply, so it ends each prompt and tool answer"
    : knowledgeRuleUnscoped(scope)
      ? "every action (no narrower scope; not placed in every_reply)"
      : [
          scope.paths.length === 0 ? "" : `paths ${scope.paths.join(", ")}`,
          scope.actions.length === 0 ? "" : `actions ${scope.actions.join(", ")}`,
          scope.roles.length === 0 ? "" : `roles ${scope.roles.join(", ")}`,
          scope.phases.length === 0 ? "" : `phases ${scope.phases.join(", ")}`,
        ]
          .filter((part) => part !== "")
          .join("; ");
  const lines = ["--- Where it applies ---", `Scope: ${where}.`];
  if ((profile.documents ?? []).length > 0)
    lines.push(`Documents it names: ${profile.documents!.join(" · ")}`);
  const derivation =
    profile.scopeDerivation?.basedOn === profile.basedOn ? profile.scopeDerivation : undefined;
  const undo = `undo: \`lervo knowledge rules restore ${ruleId} --scope\``;
  if (derivation === undefined)
    lines.push("How: not derived yet; the scope is what the rule's text names.");
  else if (derivation.outcome === "derived") {
    lines.push(
      `How: derived by ${derivation.by === "owner" ? "the owner" : "Lervo"} from the rule's words, ${
        // A check's response is the second evidence digest. Before ADR-0729 a repository-wide
        // proposal naming no documents was not checked.
        derivation.evidenceRefs.length > 1
          ? "and cross-checked"
          : "as repository-wide with no documents, which then needed no check"
      }, ${derivation.decidedAt.slice(0, 16).replace("T", " ")}Z · ${undo}`,
    );
    for (const ground of derivation.grounds) lines.push(`  ${ground.target}: "${ground.quote}"`);
    if (derivation.leftOutUnsearched === true) lines.push(LEFT_OUT_UNSEARCHED_NOTICE);
  } else if (derivation.outcome === "unsure")
    lines.push(
      `Notice: the derivation was unsure (${derivation.reasonIds.join(", ")}), so the rule keeps the scope its text names. ${unsureRetry(derivation.reasonIds)}`,
    );
  else
    lines.push(
      derivation.by === "owner"
        ? SCOPE_TAKEN_BACK.byOwner
        : SCOPE_TAKEN_BACK.byLervo(ruleId, derivation.decidedAt),
    );
  for (const answer of derivation?.answeredBy ?? []) lines.push(`  ${ruleScopeAnswerLine(answer)}`);
  // ADR-0743: where the rule is checked, decided on this text.
  const enforcement =
    profile.enforcement?.basedOn === profile.basedOn ? profile.enforcement : undefined;
  lines.push(
    enforcement === undefined
      ? "Enforced at: not decided for this text yet; the turn judge reads the rule at every Stop."
      : `Enforced at: ${knowledgeRuleEnforcementLines(enforcement).join(" · ")} (decided by ${enforcement.by === "owner" ? "the owner" : "Lervo"}, ${enforcement.decidedAt.slice(0, 16).replace("T", " ")}Z)`,
  );
  return lines.join("\n");
}

/** Who gave one answer of a derivation; what the provider did not tell reads as unknown. */
function ruleScopeAnswerLine(answer: KnowledgeRuleScopeAnsweredBy): string {
  const models = answer.models.length === 0 ? "unknown" : answer.models.join(", ");
  return `${answer.stage === "derive" ? "Proposed" : "Checked"} by: provider ${answer.provider ?? "unknown"}, model ${models}, CLI version ${answer.cliVersion ?? "unknown"}`;
}

/**
 * The rules this one took in or left beside it (ADR-0782): the held rules it merged, its sources
 * (rule lifecycle, "Merging"), and the held rules its last statement left in force, with why.
 * Empty when it records neither, as a rule written before the record does. `merged` is the
 * profile's sources this rule still supersedes, so a restored source is not listed. A rule replaced
 * only in part names the sentences and the later rule, and that rule names it back.
 */
export function formatRuleRelations(
  profile: StoredKnowledgeRuleProfile,
  merged: readonly string[],
  partlyReplaces: readonly string[] = [],
  unreadable: readonly string[] = [],
): string {
  const lines: string[] = [];
  if (merged.length > 0) lines.push(`Merged from: ${merged.join(", ")}`);
  if (partlyReplaces.length > 0)
    lines.push(
      messageText("ownerRule.related.partlyReplaces", { rules: partlyReplaces.join(", ") }),
    );
  for (const part of replacedSentencesByRule(profile.replacedParts ?? []))
    lines.push(
      messageText("ownerRule.related.partlyReplacedBy", {
        by: part.by,
        sentences: quotedSentences(part.sentences),
        ruleId: profile.ruleId,
      }),
    );
  for (const part of profile.endedParts ?? [])
    lines.push(
      messageText("ownerRule.related.partEnded", {
        endsWhen: part.endsWhen,
        sentences: quotedSentences(part.sentences),
        ruleId: profile.ruleId,
      }),
    );
  for (const entry of profile.returnedParts ?? [])
    lines.push(messageText("ownerRule.related.returned", returnedPartValues(entry)));
  if ((profile.heldKept ?? []).length > 0)
    lines.push(
      `Kept beside it when stated: ${profile.heldKept!.map((kept) => `${kept.ruleId} (${kept.reason})`).join(", ")}; retire one with \`lervo knowledge instruction retire <rule-id>\``,
    );
  if (unreadable.length > 0)
    lines.push(messageText("ownerRule.related.unreadable", { rules: unreadable.join(", ") }));
  return lines.length === 0 ? "" : `--- Related rules ---\n${lines.join("\n")}\n`;
}

export function formatKnowledgeRule(
  rule: {
    text: string;
    pending: string[];
    profile?: StoredKnowledgeRuleProfile;
    merged?: string[];
    partlyReplaces?: string[];
    unreadable?: string[];
    profileUnread?: true;
  },
  source: RuleSource | null,
): string {
  const text =
    rule.pending.length === 0
      ? rule.text.trimEnd()
      : [
          `--- In effect ---\n${rule.text.trimEnd()}`,
          ...rule.pending.map(
            (pending, index) =>
              `--- Pending owner choice ${index + 1}, not in effect ---\n${pending.trimEnd()}`,
          ),
        ].join("\n");
  const { profile } = rule;
  const ended = profile !== undefined && !knowledgeRuleInForce(profile.state);
  const standing =
    profile === undefined
      ? rule.profileUnread
        ? `${messageText("ownerRule.shown.profileUnread", {})}\n`
        : ""
      : `${ended ? formatRuleEnd(profile) : formatRuleScope(profile.ruleId, profile)}\n${formatRuleRelations(profile, rule.merged ?? [], rule.partlyReplaces, rule.unreadable)}`;
  return `${text}\n${standing}${formatRuleSource(source, ended)}`;
}

/** Why a superseded or retired rule is out of force, what replaced it, and how to bring it back. */
function formatRuleEnd(profile: StoredKnowledgeRuleProfile): string {
  const why =
    profile.state === "superseded"
      ? profile.supersededBy === null
        ? "another rule replaced it; which one is unknown"
        : `${profile.supersededBy} replaced it; read that one with \`lervo knowledge rules show ${profile.supersededBy}\``
      : profile.retiredBecause === "owner_said"
        ? "the owner ended it"
        : profile.retiredBecause === "scope_gone"
          ? "what it applied to is gone"
          : profile.retiredBecause === "ended"
            ? messageText("ownerRule.shown.ended", {})
            : "it was retired; why is unknown";
  return [
    "--- Ended ---",
    `Not in force: ${why}.`,
    `Lervo no longer delivers it. Bring it back with \`lervo knowledge rules restore ${profile.ruleId}\`.`,
  ].join("\n");
}

/** Who said each sentence of a rule, as this Mac keeps it; shown only here, never written to Git. */
function formatRuleSource(source: RuleSource | null, ended: boolean): string {
  const heading = "--- Who said it (kept on this Mac only) ---";
  if (source === null)
    return `${heading}\nNot confirmed: this Mac keeps no source for this rule.${ended ? "" : " It stays in force; Lervo takes back only a rule shown not to be the owner's."}\n`;
  const when = (index: number | null): string => {
    const message = index === null ? undefined : source.messages[index];
    if (message === undefined) return "";
    const at =
      message.saidAt === null
        ? "time no longer known"
        : `${message.saidAt.slice(0, 16).replace("T", " ")}Z`;
    if (message.via === "terminal") return ` (${at})`;
    return message.messageId === null
      ? ` (sent in the app, ${at}; the message itself is no longer kept)`
      : ` (sent in the app, ${at}, ${message.messageId})`;
  };
  const lines = source.sentences.map(({ text, label, message }) =>
    label === "owner_words"
      ? `- The owner's words${when(message)}: "${text}"`
      : label === "confirmed_at_terminal"
        ? `- Confirmed by a person at a terminal${when(message)}, not sent in the app: "${text}"`
        : label === "owner_saw_proposal"
          ? `- From the reply the owner answered${when(message)}: "${text}"`
          : `- An agent's wording, checked against the owner's words: "${text}"`,
  );
  const quoted = (words: readonly string[]) =>
    words.map((text) => `> ${text.trim().replaceAll("\n", "\n> ")}`).join("\n");
  // ADR-0938: a correction has to quote the newest statement, so it is shown apart.
  const again = restatedOwnerWords(source) ?? [];
  const first = source.ownerWords.slice(0, source.ownerWords.length - again.length);
  const newest = again
    .map((text, index) => {
      const at = when(source.messages.length - again.length + index);
      return text === ""
        ? `Stated again${at}, in words too long to keep here.\n`
        : `Stated again${at}:\n${quoted([text])}\n`;
    })
    .join("");
  return `${heading}\n${lines.join("\n")}\nThe owner's words behind it:\n${quoted(first)}\n${newest}${formatRuleChecks(source.checks)}`;
}

export function formatKnowledgeSkills(input: {
  authority: "repository" | "store";
  skills: KnowledgeSkillEntry[];
}): string {
  if (input.authority === "repository")
    return "Learned skills are still files in this repository (not migrated to the store).\n";
  if (input.skills.length === 0) return "The store has no learned skill.\n";
  return `${[
    ...input.skills.map((skill) => `  ${skill.name}  ${skill.description}`),
    "Read one in full with `lervo knowledge skills show <name>`.",
  ].join("\n")}\n`;
}

function share(count: KnowledgeUseCount): string {
  const used =
    count.usedShare === null
      ? "unknown"
      : `${count.used}/${count.loaded} rule loads (${Math.round(count.usedShare * 100)}%)`;
  return count.loadedUnacknowledged === 0
    ? used
    : `${used}; ${count.loadedUnacknowledged} more in sessions with no acknowledgement`;
}

/**
 * The used share per repository, adapter, and rule. A rule load is one rule delivered in full to
 * one session. `used` counts only rules an acknowledgement named, and only sessions that recorded
 * an acknowledgement count at all, so a share is unknown until they exist, never zero.
 */
export function formatKnowledgeUse(use: KnowledgeUseMeasurement): string {
  const lines = [
    `Owner rules used, of rule loads in acknowledged sessions: ${share(use.repository)}.`,
    "A rule load is one rule delivered in full to one session. Used counts only rules an acknowledgement named (`lervo knowledge ack --applied <rule-id>`).",
  ];
  for (const [adapter, count] of Object.entries(use.byAdapter))
    lines.push(`  ${adapter}: ${share(count)}`);
  for (const [ruleId, count] of Object.entries(use.byRule))
    lines.push(`${ruleId}: ${share(count)}`);
  const named = Object.entries(use.namedWithoutDelivery);
  if (named.length > 0)
    lines.push(
      `Named without a delivery in that session: ${named.map(([ruleId, sessions]) => `${ruleId} (${sessions})`).join(", ")}.`,
    );
  return `${lines.join("\n")}\n`;
}

/**
 * Each owner rule with who said its sentences, as this Mac keeps it. Nothing is taken back for
 * having no source: only a rule shown not to be the owner's is, and no source shows nothing.
 */
export function formatKnowledgeRuleAudit(
  rules: readonly { ruleId: string; title: string; source: RuleSource | null }[],
): string {
  const unsourced = rules.filter((rule) => rule.source === null).length;
  const lines = rules.map(({ ruleId, title, source }) => {
    if (source === null)
      return `  ${ruleId}  ${title}\n    no source on this Mac: not confirmed, in force`;
    const count = (label: RuleSource["sentences"][number]["label"]) =>
      source.sentences.filter((sentence) => sentence.label === label).length;
    return `  ${ruleId}  ${title}\n    the owner's words ${count("owner_words")}, the reply the owner answered ${count("owner_saw_proposal")}, an agent's checked wording ${count("checked_wording")}, confirmed at a terminal ${count("confirmed_at_terminal")}`;
  });
  return [
    `${rules.length} owner rules; ${rules.length - unsourced} with a source on this Mac, ${unsourced} without.`,
    ...lines,
    "Read one with `lervo knowledge rules show <rule-id>`. A rule without a source stays in force.",
  ]
    .join("\n")
    .concat("\n");
}
