import {
  knowledgeScopeMatch,
  type KnowledgeDeliveryActor,
  type KnowledgeDeliveryTrigger,
} from "./knowledge-delivery-scope.js";
import { knowledgeRuleDeliveredText, type KnowledgeRuleProfile } from "./knowledge-rule-profile.js";

/** Delivery budgets in characters (delivery, "Session start" and "Before an action"). */
export const KNOWLEDGE_SESSION_START_CHARACTERS = 2000;
export const KNOWLEDGE_ACTION_CHARACTERS = 1500;

/** What a session has received, which the next delivery leaves out (delivery, "Once per session"). */
export interface KnowledgeDeliverySessionState {
  /**
   * Rule ID to the content hash the session received, full text or title line, or to
   * `named:<hash>` for a rule too long for any delivery, which is named by ID once.
   */
  delivered: Readonly<Record<string, string>>;
  /** Scopes whose call was denied once already; a scope is denied at most once per session. */
  deniedScopes: readonly string[];
}

export interface KnowledgeOmittedRule {
  itemId: string;
  reason: "character_limit" | "not_applicable";
}

export interface KnowledgeDeliverySelection {
  /** `deny` refuses the call with `text` as its reason; `context` adds `text`; `none` says nothing. */
  decision: "context" | "deny" | "none";
  text: string;
  /** Every rule chosen for this delivery: full text, title line, or omitted for space. */
  selectedRuleIds: string[];
  /** The rules whose full text is in `text`. */
  loadedRuleIds: string[];
  /** The rules shown only by a title line: dormant or `reference` rules (delivery, "Before an action"). */
  titleRuleIds: string[];
  omittedRules: KnowledgeOmittedRule[];
  /** Applicable rules this session received already, so they are left out. */
  alreadyDelivered: number;
  /** The state after this delivery. */
  session: KnowledgeDeliverySessionState;
}

const WEIGHT_ORDER = { required: 0, normal: 1, reference: 2 } as const;
const NAMED = "named:";
const MAXIMUM_DELIVERED = 256;
const MAXIMUM_DENIED_SCOPES = 64;

interface Candidate {
  rule: KnowledgeRuleProfile;
  narrowness: number;
  changed: boolean;
}

/** Relevance (delivery, "Before an action"): weight, how narrowly the scope matches, used share. */
function byRelevance(usedShare: ReadonlyMap<string, number>) {
  return (left: Candidate, right: Candidate) =>
    WEIGHT_ORDER[left.rule.weight] - WEIGHT_ORDER[right.rule.weight] ||
    right.narrowness - left.narrowness ||
    (usedShare.get(right.rule.ruleId) ?? 0) - (usedShare.get(left.rule.ruleId) ?? 0) ||
    (left.rule.ruleId < right.rule.ruleId ? -1 : left.rule.ruleId > right.rule.ruleId ? 1 : 0);
}

const showCommand = (ruleId: string) => `\`lervo knowledge rules show ${ruleId}\``;

/**
 * One rule in full: its text without the frontmatter, then the documents it names as one compact
 * line, so the agent reads them before relying on the rule (delivery, "What is delivered").
 */
export function knowledgeRuleBlock(rule: KnowledgeRuleProfile, changed = false): string {
  const note = changed ? " (changed since this session last received it)" : "";
  const documents = rule.documents ?? [];
  const named = documents.length === 0 ? "" : `\nDocuments it names: ${documents.join(" · ")}`;
  return `Owner rule ${rule.ruleId}${note}:\n${knowledgeRuleDeliveredText(rule.text)}${named}`;
}

const fullBlock = (candidate: Candidate) => knowledgeRuleBlock(candidate.rule, candidate.changed);

function titleLine(rule: KnowledgeRuleProfile): string {
  const state =
    rule.state === "dormant" ? `dormant, ${rule.dormantBecause ?? "scope_unmatched"}` : rule.weight;
  return `- ${rule.title} (${state}) · ${showCommand(rule.ruleId)}`;
}

function omittedLine(ruleIds: readonly string[], room: number): string {
  if (ruleIds.length === 0) return "";
  const head =
    "Also applies, not shown for space; read each with `lervo knowledge rules show <rule-id>`: ";
  let listed = ruleIds.length;
  for (; listed > 0; listed -= 1) {
    const rest = ruleIds.length - listed;
    const line = `${head}${ruleIds.slice(0, listed).join(", ")}${rest > 0 ? `, +${rest} more` : ""}.`;
    if (line.length <= room) return line;
  }
  return `${head}+${ruleIds.length} more (\`lervo knowledge rules\`).`;
}

/**
 * The scopes a write or action delivered rules for: the action itself, or each path pattern of the
 * delivered rules (`*` for a rule with no paths). A scope is denied at most once per session.
 */
function scopeKeys(trigger: KnowledgeDeliveryTrigger, loaded: readonly Candidate[]): string[] {
  if (trigger.kind === "action") return [`action:${trigger.action}`];
  const keys = new Set<string>();
  for (const { rule } of loaded)
    for (const pattern of rule.scope.paths.length === 0 ? ["*"] : rule.scope.paths)
      keys.add(`path:${pattern}`);
  return [...keys].sort();
}

function sessionCountLine(remaining: number): string {
  return `${remaining} more owner rule${remaining === 1 ? "" : "s"} reach you before the reads and actions they cover. Read any now with \`lervo knowledge rules show <rule-id>\` (all: \`lervo knowledge rules\`) and learned skills with \`lervo knowledge skills show <name>\`.`;
}

/**
 * Chooses what one delivery carries (delivery, "What is delivered"). It starts with `header`, the
 * version line, then the applicable rules this session has not received, by relevance, while
 * they fit in `characterLimit`. Dormant and `reference` rules get one title line. Rules that do
 * not fit are named by ID. A write or action whose scope has a `required` or `normal` rule the
 * session has not received is denied once per scope, with the rules as the reason.
 */
export function selectKnowledgeDelivery(input: {
  header: string;
  rules: readonly KnowledgeRuleProfile[];
  trigger: KnowledgeDeliveryTrigger;
  actor: KnowledgeDeliveryActor;
  session: KnowledgeDeliverySessionState;
  characterLimit: number;
  usedShare?: ReadonlyMap<string, number>;
}): KnowledgeDeliverySelection {
  const { trigger, session } = input;
  const full: Candidate[] = [];
  const titles: Candidate[] = [];
  let alreadyDelivered = 0;
  let remaining = 0;
  for (const rule of input.rules) {
    if (rule.state === "superseded" || rule.state === "retired") continue;
    const narrowness = knowledgeScopeMatch(rule, trigger, input.actor);
    const received = session.delivered[rule.ruleId];
    if (narrowness === null) {
      if (trigger.kind === "session_start" && rule.state === "active" && received === undefined)
        remaining += 1;
      continue;
    }
    if (received === rule.contentHash || received === `${NAMED}${rule.contentHash}`) {
      alreadyDelivered += 1;
      continue;
    }
    const candidate = { rule, narrowness, changed: received !== undefined };
    if (rule.state === "dormant" || rule.weight === "reference") titles.push(candidate);
    else full.push(candidate);
  }
  const order = byRelevance(input.usedShare ?? new Map());
  full.sort(order);
  titles.sort(order);

  const parts = [input.header];
  const loaded: Candidate[] = [];
  const shown: Candidate[] = [];
  const omitted: Candidate[] = [];
  const countLine = trigger.kind === "session_start" ? sessionCountLine(remaining) : "";
  const length = (extra: readonly string[]) =>
    [...parts, ...extra].filter((part) => part !== "").join("\n\n").length;
  // The line naming omitted rules shortens itself to fit, down to a count, so packing reserves
  // only that count's line and a rule that fits beside it is never left out for the IDs.
  const reserve = (left: readonly Candidate[]) => [
    omittedLine(
      left.map((candidate) => candidate.rule.ruleId),
      0,
    ),
    countLine,
  ];
  for (const [index, candidate] of full.entries()) {
    const block = fullBlock(candidate);
    const rest = [...omitted, ...full.slice(index + 1), ...titles];
    if (length([block, ...reserve(rest)]) <= input.characterLimit) {
      parts.push(block);
      loaded.push(candidate);
    } else omitted.push(candidate);
  }
  const lines: string[] = [];
  for (const [index, candidate] of titles.entries()) {
    const line = titleLine(candidate.rule);
    const rest = [...omitted, ...titles.slice(index + 1)];
    if (length([[...lines, line].join("\n"), ...reserve(rest)]) <= input.characterLimit) {
      lines.push(line);
      shown.push(candidate);
    } else omitted.push(candidate);
  }
  if (lines.length > 0) parts.push(`Also applies; read before relying on it:\n${lines.join("\n")}`);
  const room = input.characterLimit - length([countLine]) - 2 * "\n\n".length;
  parts.push(
    omittedLine(
      omitted.map((candidate) => candidate.rule.ruleId),
      room,
    ),
    countLine,
  );

  // Only a rule whose full text the reason carries is a cause to deny.
  const keys =
    (trigger.kind === "write" || trigger.kind === "action") && loaded.length > 0
      ? scopeKeys(trigger, loaded)
      : [];
  const deny = keys.some((key) => !session.deniedScopes.includes(key));
  const delivered = { ...session.delivered };
  for (const candidate of [...loaded, ...shown])
    delivered[candidate.rule.ruleId] = candidate.rule.contentHash;
  // A rule too long for any delivery is named once; one left out beside others comes next time.
  for (const candidate of omitted)
    if (`${input.header}\n\n${fullBlock(candidate)}`.length > input.characterLimit)
      delivered[candidate.rule.ruleId] = `${NAMED}${candidate.rule.contentHash}`;
  const nothing = loaded.length + shown.length + omitted.length === 0;
  const text = parts.filter((part) => part !== "").join("\n\n");
  return {
    decision: deny ? "deny" : nothing && trigger.kind !== "session_start" ? "none" : "context",
    text: nothing && trigger.kind !== "session_start" ? "" : text,
    selectedRuleIds: [...loaded, ...shown, ...omitted].map((candidate) => candidate.rule.ruleId),
    loadedRuleIds: loaded.map((candidate) => candidate.rule.ruleId),
    titleRuleIds: shown.map((candidate) => candidate.rule.ruleId),
    omittedRules: omitted.map((candidate) => ({
      itemId: candidate.rule.ruleId,
      reason: "character_limit",
    })),
    alreadyDelivered,
    session: {
      delivered: boundedDelivered(delivered),
      deniedScopes: deny
        ? [...new Set([...session.deniedScopes, ...keys])].slice(-MAXIMUM_DENIED_SCOPES)
        : [...session.deniedScopes],
    },
  };
}

/** Keeps the newest entries, so a long session's state stays bounded. */
function boundedDelivered(delivered: Record<string, string>): Record<string, string> {
  const entries = Object.entries(delivered);
  return entries.length <= MAXIMUM_DELIVERED
    ? delivered
    : Object.fromEntries(entries.slice(entries.length - MAXIMUM_DELIVERED));
}

/** The empty state of a session that has received nothing, or whose context was compacted. */
export const EMPTY_KNOWLEDGE_DELIVERY_SESSION: KnowledgeDeliverySessionState = {
  delivered: {},
  deniedScopes: [],
};
