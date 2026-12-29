// ADR-0728: in a session whose launch carried the session block, and whose hook environment names
// that launch, the rules the block carried at their current content count as delivered: the
// delivery records them as `loaded` at the launch, never `injected`, and sends none of them again.
// A rule that changed since is not counted, so it goes in full at its new hash. A rule retired or
// superseded since the launch is told once, with its successor, and named in one line by each
// later answer until the next launch. Another launch of the session replaces the system prompt, so
// what only the earlier one carried is no longer held: it goes again where it applies, and the
// delivery that notes the new launch names it as no longer applying (ADR-0949).
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleBlock,
  knowledgeRuleDeliveredToken,
  knowledgeRuleInForce,
  type KnowledgeRuleProfile,
} from "@lervo/repository-knowledge";
import {
  readKnowledgeRuleProfile,
  readKnowledgeStore,
  type DeliverableKnowledgeRules,
} from "@lervo/repository-knowledge-runtime";

import {
  launchIdOf,
  readSessionPromptEvidence,
  recordRetiredRulesTold,
  type SessionPromptEvidence,
} from "./session-prompt-evidence.js";
import type { TerminalDeliveryRecord } from "./terminal-knowledge-delivery-record.js";
import type { TerminalKnowledgeSession } from "./terminal-knowledge-session.js";

/** What the launch's evidence changes in one delivery. */
export interface LaunchCarriedRules {
  session: TerminalKnowledgeSession;
  /** What the answer says of rules that no longer apply, or null. */
  notice: string | null;
  /** Notes that the answer carrying the notice was given. */
  told(): Promise<void>;
}

interface LaunchInput {
  evidenceRoot: string;
  provider: string;
  providerSessionId: string;
  environment: NodeJS.ProcessEnv;
  rules: DeliverableKnowledgeRules;
  session: TerminalKnowledgeSession;
  storage: KnowledgeStoreStorage;
  record: (delivery: TerminalDeliveryRecord) => Promise<TerminalKnowledgeSession>;
}

/** A delivery the launch's evidence changes nothing of. */
export const launchCarriedNothing = (session: TerminalKnowledgeSession): LaunchCarriedRules => ({
  session,
  notice: null,
  told: async () => undefined,
});

/**
 * Whether a rule the launch carried no longer applies: retired or superseded, or gone from the
 * rules Lervo could read with nothing to say it was only unread. A rule whose file or item could
 * not be read, or any rule on a host that holds no knowledge yet, is not retired: the session is
 * told nothing about it here, and ADR-0719's delivery names what it could not read.
 */
export function noLongerApplies(
  rules: Pick<DeliverableKnowledgeRules, "rules" | "unreadable" | "emptyHost">,
  ruleId: string,
): boolean {
  const rule = rules.rules.find((candidate) => candidate.ruleId === ruleId);
  if (rule !== undefined) return rule.state === "retired" || rule.state === "superseded";
  return !rules.emptyHost && !rules.unreadable.includes(ruleId);
}

/**
 * The state once the hook's environment names another launch than the one whose rules it counts, or
 * none, as in a session a terminal reopened: those rules are not held, and `left` names them. A
 * rule a hook answer gave in this context stays held.
 */
function withoutEarlierLaunch(
  session: TerminalKnowledgeSession,
  launchId: string | null,
): { session: TerminalKnowledgeSession; left: string[] } {
  const { launchRules, ...rest } = session;
  if (launchRules === undefined || launchRules.launchId === launchId) return { session, left: [] };
  const delivered = Object.fromEntries(
    Object.entries(session.delivered).filter(([id, hash]) => launchRules.rules[id] !== hash),
  );
  return { session: { ...rest, delivered }, left: Object.keys(launchRules.rules) };
}

/** Counts `marked` as delivered by the launch, and records them with what it no longer carries. */
async function recordLaunchRules(
  input: LaunchInput,
  from: ReturnType<typeof withoutEarlierLaunch>,
  launchId: string | null,
  marked: readonly { ruleId: string; contentHash: string }[],
): Promise<TerminalKnowledgeSession> {
  const ids = marked.map((rule) => rule.ruleId);
  const dropped = from.left.filter((ruleId) => !ids.includes(ruleId));
  if (ids.length + dropped.length === 0) return from.session;
  const hashes = Object.fromEntries(marked.map((rule) => [rule.ruleId, rule.contentHash]));
  const held = { ...from.session.launchRules?.rules, ...hashes };
  const blocks = input.rules.rules.filter((rule) => ids.includes(rule.ruleId));
  return input.record({
    session: {
      ...from.session,
      delivered: { ...from.session.delivered, ...hashes },
      ...(launchId === null ? {} : { launchRules: { launchId, rules: held } }),
    },
    trigger: "launch",
    decision: "context",
    selectedRuleIds: [...ids, ...dropped],
    loadedRuleIds: ids,
    omittedRules: dropped.map((itemId) => ({ itemId, reason: "not_applicable" as const })),
    ruleForms: ids.map((ruleId) => ({ ruleId, form: "full" as const })),
    outputCharacters: blocks.reduce((sum, rule) => sum + knowledgeRuleBlock(rule).length, 0),
    observe: false,
  });
}

/**
 * Applies the launch's evidence to a delivery. Without matching evidence it only stops counting
 * what an earlier launch carried.
 */
export async function applyLaunchCarriedRules(input: LaunchInput): Promise<LaunchCarriedRules> {
  const launchId = launchIdOf(input.environment);
  const from = withoutEarlierLaunch(input.session, launchId);
  const evidence = await readSessionPromptEvidence(input).catch(() => null);
  if (evidence === null)
    return launchCarriedNothing(await recordLaunchRules(input, from, launchId, []));
  const current = new Map(input.rules.rules.map((rule) => [rule.ruleId, rule]));
  const carried = evidence.rules.filter((rule) => {
    const now = current.get(rule.ruleId);
    return (
      now !== undefined &&
      knowledgeRuleInForce(now.state) &&
      knowledgeRuleDeliveredToken(now) === rule.contentHash
    );
  });
  const marked = carried.filter((rule) => from.session.delivered[rule.ruleId] !== rule.contentHash);
  const session = await recordLaunchRules(input, from, launchId, marked);
  const retired = evidence.rules.filter((rule) => noLongerApplies(input.rules, rule.ruleId));
  if (retired.length === 0) return launchCarriedNothing(session);
  const untold = retired.filter((rule) => !evidence.told.includes(rule.ruleId));
  const successors = await successorsOf(input.storage, untold, current);
  return {
    session,
    notice: retiredNotice(retired, evidence, successors),
    told: () =>
      untold.length === 0
        ? Promise.resolve()
        : recordRetiredRulesTold(
            input,
            evidence,
            untold.map((rule) => rule.ruleId),
          ).catch(() => undefined),
  };
}

/** The successor each superseded rule names in the store; none for a rule the store cannot read. */
async function successorsOf(
  storage: KnowledgeStoreStorage,
  rules: readonly { ruleId: string }[],
  current: ReadonlyMap<string, KnowledgeRuleProfile>,
): Promise<Map<string, string>> {
  const successors = new Map<string, string>();
  const superseded = rules.filter((rule) => current.get(rule.ruleId)?.state === "superseded");
  if (superseded.length === 0) return successors;
  const ledger = (() => {
    try {
      return readKnowledgeStore(storage);
    } catch {
      return null;
    }
  })();
  if (ledger === null) return successors;
  for (const rule of superseded) {
    const profile = await readKnowledgeRuleProfile(storage, ledger, rule.ruleId).catch(() => null);
    if (profile?.supersededBy !== null && profile?.supersededBy !== undefined)
      successors.set(rule.ruleId, profile.supersededBy);
  }
  return successors;
}

/** The notice: in full for a rule not yet told, one line for each told one. */
export function retiredNotice(
  retired: readonly { ruleId: string }[],
  evidence: Pick<SessionPromptEvidence, "told">,
  successors: ReadonlyMap<string, string>,
): string {
  return retired
    .map(({ ruleId }) => {
      if (evidence.told.includes(ruleId)) return `No longer applies: ${ruleId}`;
      const successor = successors.get(ruleId);
      return `Owner rule ${ruleId} in this session's system prompt no longer applies; do not follow it.${
        successor === undefined
          ? ""
          : ` ${successor} replaces it; read it with \`lervo knowledge rules show ${successor}\`.`
      }`;
    })
    .join("\n");
}
