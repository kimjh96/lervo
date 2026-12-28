// The change a session has not acknowledged (ADR-0687, delivery, "Next tool call after a change"
// and "Enforcement points"): the owner rules it received whose text changed, that no longer apply,
// or that can no longer be read, with their earlier text, and the paths already touched in scope.
import { knowledgeGlobMatch } from "./knowledge-delivery-scope.js";
import type { KnowledgeDeliverySessionState } from "./knowledge-delivery-selection.js";
import {
  isAgentMemoryItemId,
  memoryChangeLine,
  type KnowledgeMemoryChange,
} from "./knowledge-memory-change.js";
import { knowledgeRuleProfile, type KnowledgeRuleProfile } from "./knowledge-rule-profile.js";
import {
  deliveredTokenContentHash,
  knowledgeRuleDeliveredToken,
  replacedPartsNote,
} from "./knowledge-rule-replaced-parts.js";

const NAMED = "named:";
const MAXIMUM_LISTED_PATHS = 20;

/**
 * One rule this session received that changed since: its text, or the sentences later rules took the
 * place of, `changed`; it was `removed`,
 * superseded, or retired; or it is `unreadable`, its file or profile unreadable now, so whether it
 * changed is unknown and the text the session received still applies.
 */
export interface KnowledgeRuleChange {
  ruleId: string;
  kind: "changed" | "removed" | "unreadable";
  /** The content hash the session received. */
  earlierHash: string;
  /** The rule now; null when it was removed or cannot be read. */
  current: KnowledgeRuleProfile | null;
}

/**
 * The rules in `session` whose text changed, or that were removed, superseded, or retired since the
 * session received them, or that are in `unreadable` now. A rule the session has not received yet
 * is not a change to it: delivery brings it before the reads and actions its scope covers. An
 * unreadable rule is never reported as changed or removed, which would be a guess.
 */
export function knowledgeRuleChanges(
  rules: readonly KnowledgeRuleProfile[],
  session: Pick<KnowledgeDeliverySessionState, "delivered">,
  unreadable: readonly string[] = [],
): KnowledgeRuleChange[] {
  const byId = new Map(rules.map((rule) => [rule.ruleId, rule]));
  const changes: KnowledgeRuleChange[] = [];
  for (const [ruleId, received] of Object.entries(session.delivered)) {
    // Agent memory shares the delivered set but is no owner rule; its changes are told apart.
    if (isAgentMemoryItemId(ruleId)) continue;
    const token = received.startsWith(NAMED) ? received.slice(NAMED.length) : received;
    const earlierHash = deliveredTokenContentHash(token);
    const current = byId.get(ruleId);
    if (unreadable.includes(ruleId))
      changes.push({ ruleId, kind: "unreadable", earlierHash, current: null });
    else if (current === undefined || current.state === "superseded" || current.state === "retired")
      changes.push({ ruleId, kind: "removed", earlierHash, current: null });
    else if (knowledgeRuleDeliveredToken(current) !== token)
      changes.push({ ruleId, kind: "changed", earlierHash, current });
  }
  return changes.sort((left, right) => (left.ruleId < right.ruleId ? -1 : 1));
}

/**
 * Why the change is told: at a tool call that already ran, or as the reason an action is held. A
 * tool call of a session the gate never holds, such as the owner's own terminal, is not asked to
 * acknowledge.
 */
export type KnowledgeChangeOccasion =
  | { kind: "tool_call"; heldUntilAcknowledged: boolean }
  | { kind: "held"; action: "commit" | "push" | "merge" | "claim" };

export interface KnowledgeChangeDelivery {
  text: string;
  /** The changed or removed rules whose text is in `text`; an unreadable rule's is not current. */
  shownRuleIds: string[];
  /** The changes named by ID only, for space; the next delivery brings them. */
  omittedRuleIds: string[];
  /** The session's delivered set with each shown change replaced by what it is now. */
  delivered: Record<string, string>;
}

function opening(occasion: KnowledgeChangeOccasion, version: number): string {
  return occasion.kind === "tool_call"
    ? `Owner rules changed since this session last acknowledged them; they are now at v${version}. The tool call this note comes with already ran on the earlier rules: check its result against the change below.`
    : `Held: this session has not acknowledged the owner rules now in effect, at v${version}. The ${occasion.action} did not run.`;
}

function closing(occasion: KnowledgeChangeOccasion, version: number): string {
  if (occasion.kind === "tool_call" && !occasion.heldUntilAcknowledged) return "";
  return `Acknowledge with \`lervo knowledge ack --version ${version} [--applied <rule-id>...]\` before you commit, push, merge, or claim, naming each rule you applied.`;
}

function changeBlock(change: KnowledgeRuleChange, earlierText: string | null): string {
  const earlier = earlierText?.trim() ?? "(the earlier text is not available on this host)";
  if (change.kind === "unreadable")
    return `Owner rule ${change.ruleId} could not be read; its last received text still applies:\n${earlier}`;
  if (change.current === null)
    return `Owner rule ${change.ruleId} no longer applies. It said:\n${earlier}`;
  return `Owner rule ${change.ruleId} changed. Before:\n${earlier}\nNow:\n${change.current.text.trim()}${replacedPartsNote(change.current.replacedParts)}`;
}

/** The touched paths a change's earlier or current scope covers; a rule without paths covers all. */
function touchedInScope(
  changes: readonly KnowledgeRuleChange[],
  earlierTexts: ReadonlyMap<string, string>,
  touchedPaths: readonly string[],
): string[] {
  const globs: string[] = [];
  for (const change of changes) {
    const earlierText = earlierTexts.get(change.earlierHash);
    const earlier =
      earlierText === undefined
        ? null
        : knowledgeRuleProfile(change.ruleId, earlierText, change.earlierHash);
    for (const profile of [earlier, change.current]) {
      if (profile === null) continue;
      if (profile.scope.paths.length === 0) return [...new Set(touchedPaths)].sort();
      globs.push(...profile.scope.paths);
    }
  }
  return [...new Set(touchedPaths)]
    .filter((path) => globs.some((glob) => knowledgeGlobMatch(glob, path) !== null))
    .sort();
}

function touchedLine(paths: readonly string[]): string {
  if (paths.length === 0) return "";
  const listed = paths.slice(0, MAXIMUM_LISTED_PATHS).join(", ");
  const rest = paths.length - MAXIMUM_LISTED_PATHS;
  return `Already written or staged in a changed rule's scope; candidates to check, not findings: ${listed}${rest > 0 ? `, +${rest} more` : ""}.`;
}

/** Unreadable rules this session never received: no text to show, and still named. */
function unreadableLine(ruleIds: readonly string[]): string {
  if (ruleIds.length === 0) return "";
  return `Also could not be read, and not received in this session, so whether they changed is unknown: ${ruleIds.join(", ")}.`;
}

function omittedLine(ruleIds: readonly string[]): string {
  if (ruleIds.length === 0) return "";
  return `Also changed, not shown for space; read each with \`lervo knowledge rules show <rule-id>\`: ${ruleIds.join(", ")}.`;
}

/**
 * The change as one delivery within `characterLimit`: the version line, what happened, each change
 * with its earlier text while it fits, the touched paths, and how to acknowledge. A change that
 * does not fit is named by ID and stays in the delivered set as it was, so the next delivery
 * brings it. A session with no received rule changed is still told that the rules changed, since
 * a rule's lifecycle or a rule it has not received may be what changed.
 */
export function composeKnowledgeChange(input: {
  header: string;
  version: number;
  occasion: KnowledgeChangeOccasion;
  changes: readonly KnowledgeRuleChange[];
  /** The earlier text of each change, by content hash, where this host still has it. */
  earlierTexts: ReadonlyMap<string, string>;
  /** Repository-relative paths this turn wrote or the checkout has staged. */
  touchedPaths: readonly string[];
  delivered: Readonly<Record<string, string>>;
  characterLimit: number;
  /** Every rule whose file or profile could not be read; those not received are named by ID. */
  unreadableRuleIds?: readonly string[];
  /** Memory the session received that is no longer delivered; told as memory, while it fits. */
  memoryChanges?: readonly KnowledgeMemoryChange[];
}): KnowledgeChangeDelivery {
  const touched = touchedLine(
    touchedInScope(input.changes, input.earlierTexts, input.touchedPaths),
  );
  const head = [input.header, opening(input.occasion, input.version)];
  const received = new Set(input.changes.map((change) => change.ruleId));
  const tail = [
    unreadableLine((input.unreadableRuleIds ?? []).filter((ruleId) => !received.has(ruleId))),
    touched,
    closing(input.occasion, input.version),
  ];
  const shown: KnowledgeRuleChange[] = [];
  const memoryShown: string[] = [];
  const blocks: string[] = [];
  const omitted: string[] = [];
  const join = (parts: readonly string[]) => parts.filter((part) => part !== "").join("\n\n");
  for (const [index, change] of input.changes.entries()) {
    const block = changeBlock(change, input.earlierTexts.get(change.earlierHash) ?? null);
    const later = input.changes.slice(index + 1).map((next) => next.ruleId);
    const candidate = join([
      ...head,
      ...blocks,
      block,
      omittedLine([...omitted, ...later]),
      ...tail,
    ]);
    if (candidate.length <= input.characterLimit) {
      blocks.push(block);
      shown.push(change);
    } else omitted.push(change.ruleId);
  }
  for (const change of input.memoryChanges ?? []) {
    const line = memoryChangeLine(change);
    if (
      join([...head, ...blocks, line, omittedLine(omitted), ...tail]).length > input.characterLimit
    )
      continue;
    blocks.push(line);
    memoryShown.push(change.itemId);
  }
  const delivered = { ...input.delivered };
  // Memory told as no longer delivered leaves the set; one not told yet is told next time.
  for (const itemId of memoryShown) delete delivered[itemId];
  // An unreadable rule keeps what the session received: it still applies.
  for (const change of shown)
    if (change.kind === "removed") delete delivered[change.ruleId];
    else if (change.current !== null)
      delivered[change.ruleId] = knowledgeRuleDeliveredToken(change.current);
  return {
    text: join([...head, ...blocks, omittedLine(omitted), ...tail]),
    shownRuleIds: shown
      .filter((change) => change.kind !== "unreadable")
      .map((change) => change.ruleId),
    omittedRuleIds: omitted,
    delivered,
  };
}
