// Which owner rules a turn's writes were checked against (pli_c15a8772; delivery, "Rules a turn's
// writes were checked against"): kept in the session's host-private state while the turn runs,
// ended at its Stop or at the next prompt, and recorded after the turn by the observer.
import {
  KNOWLEDGE_NAMED_DELIVERY,
  knowledgeRuleRepositoryWide,
  knowledgeScopeMatch,
  type KnowledgeDeliveryTrigger,
  type KnowledgeRuleProfile,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import type { KnowledgeTurnRuleMissing } from "@lervo/repository-knowledge-runtime";

/** Each rule's worst state across the turn's writes: `held`, or why it was not held in full. */
export type TurnRuleState = "held" | KnowledgeTurnRuleMissing;

/** The running turn's checks. */
export interface TurnRuleChecks {
  /** When the turn's first write was checked; with the session, it names the turn. */
  startedAt: string;
  agentId: string | null;
  /** The store version at the turn's last checked write. */
  version: number;
  /** Distinct repository-relative paths the turn's checked writes wrote, at most 64. */
  paths: string[];
  uncheckedWrites: number;
  rules: Record<string, TurnRuleState>;
  /** Rule selections at a write beyond the rules one record keeps, counted per write. */
  uncountedSelections: number;
}

/** A turn that ended and waits for the observer to record it. */
export interface EndedTurnRuleChecks extends Omit<TurnRuleChecks, "paths"> {
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  endedBy: "stop" | "next_prompt";
  writtenPaths: number;
}

export interface TurnRuleCheckState {
  turnChecks?: TurnRuleChecks;
  /** Ended turns not yet recorded, oldest first. */
  endedTurnChecks?: EndedTurnRuleChecks[];
}

/** Rules one turn's record keeps; the session's state stays within its 64 KiB. */
export const MAXIMUM_TURN_RULES = 64;
const MAXIMUM_TURN_PATHS = 64;
/** Ended turns that wait for the observer; an older one is dropped unrecorded. */
export const MAXIMUM_ENDED_TURNS = 4;

const ACTOR = { role: null, phase: null } as const;

/** Whether the session held `rule` in full: its current text, never a title line or an ID. */
export function turnRuleState(
  rule: KnowledgeRuleProfile,
  delivered: Readonly<Record<string, string>>,
): TurnRuleState {
  const received = delivered[rule.ruleId];
  if (received === undefined) return "not_received";
  if (received === `${KNOWLEDGE_NAMED_DELIVERY}${rule.contentHash}`) return "title_only";
  if (received !== rule.contentHash) return "older_text";
  // A dormant or `reference` rule is delivered by its title line, which the set cannot tell apart.
  return rule.state === "dormant" || rule.weight === "reference" ? "title_only" : "held";
}

/** The rules a write selects by its paths: never the rules that apply to every action. */
function selectedBy(
  rules: readonly KnowledgeRuleProfile[],
  trigger: KnowledgeDeliveryTrigger,
): KnowledgeRuleProfile[] {
  return rules.filter(
    (rule) =>
      rule.state !== "superseded" &&
      rule.state !== "retired" &&
      !knowledgeRuleRepositoryWide(rule) &&
      knowledgeScopeMatch(rule, trigger, ACTOR) !== null,
  );
}

function started(
  checks: TurnRuleChecks | undefined,
  agentId: string | null,
  version: number,
  now: Date,
): TurnRuleChecks {
  return (
    checks ?? {
      startedAt: now.toISOString(),
      agentId,
      version,
      paths: [],
      uncheckedWrites: 0,
      rules: {},
      uncountedSelections: 0,
    }
  );
}

/**
 * Adds the writes of a call the hook let run: each rule a write selects, held when `delivered`,
 * the set before this call's answer, holds it in full. Text the answer itself carries reaches the
 * model after the call was written, so it does not count. A rule missing at any write stays
 * missing for the turn, with the first reason found.
 */
export function withCheckedWrites<S extends TurnRuleCheckState>(
  session: S,
  input: {
    rules: readonly KnowledgeRuleProfile[];
    triggers: readonly KnowledgeDeliveryTrigger[];
    delivered: Readonly<Record<string, string>>;
    version: number;
    agentId: string | null;
    now: Date;
  },
): S {
  const writes = input.triggers.filter((trigger) => trigger.kind === "write");
  if (writes.length === 0) return session;
  const checks = started(session.turnChecks, input.agentId, input.version, input.now);
  const rules = { ...checks.rules };
  let uncounted = checks.uncountedSelections;
  for (const write of writes)
    for (const rule of selectedBy(input.rules, write)) {
      const state = turnRuleState(rule, input.delivered);
      const earlier = rules[rule.ruleId];
      if (earlier === undefined && Object.keys(rules).length >= MAXIMUM_TURN_RULES) uncounted += 1;
      else if (earlier === undefined || earlier === "held") rules[rule.ruleId] = state;
    }
  const written = writes.flatMap((write) => write.paths);
  return {
    ...session,
    turnChecks: {
      ...checks,
      agentId: input.agentId ?? checks.agentId,
      version: input.version,
      paths: [...new Set([...checks.paths, ...written])].slice(0, MAXIMUM_TURN_PATHS),
      rules,
      uncountedSelections: uncounted,
    },
  };
}

/** Counts a write whose hook did not finish: it ran, and nothing checked it. */
export function withUncheckedWrite<S extends TurnRuleCheckState>(session: S, now: Date): S {
  const checks = started(session.turnChecks, null, 0, now);
  return { ...session, turnChecks: { ...checks, uncheckedWrites: checks.uncheckedWrites + 1 } };
}

/** Ends the running turn, if it wrote, so the observer records it. */
export function withTurnChecksEnded<S extends TurnRuleCheckState>(
  session: S,
  input: {
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    endedBy: EndedTurnRuleChecks["endedBy"];
  },
): S {
  const checks = session.turnChecks;
  if (checks === undefined) return session;
  const { turnChecks: _ended, ...rest } = session;
  const { paths, ...kept } = checks;
  const ended: EndedTurnRuleChecks = {
    ...kept,
    provider: input.provider,
    providerSessionId: input.providerSessionId,
    endedBy: input.endedBy,
    writtenPaths: paths.length,
  };
  return {
    ...rest,
    endedTurnChecks: [...(session.endedTurnChecks ?? []), ended].slice(-MAXIMUM_ENDED_TURNS),
  } as S;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
const RULE_STATES = new Set<unknown>(["held", "not_received", "older_text", "title_only"]);

function checksOf(value: unknown): Omit<TurnRuleChecks, "paths"> | null {
  if (!isRecord(value) || !isRecord(value.rules)) return null;
  const rules = Object.entries(value.rules).filter((entry) => RULE_STATES.has(entry[1]));
  if (
    typeof value.startedAt !== "string" ||
    (value.agentId !== null && typeof value.agentId !== "string") ||
    !count(value.version) ||
    !count(value.uncheckedWrites) ||
    !count(value.uncountedSelections)
  )
    return null;
  return {
    startedAt: value.startedAt,
    agentId: value.agentId as string | null,
    version: value.version as number,
    uncheckedWrites: value.uncheckedWrites as number,
    rules: Object.fromEntries(rules.slice(0, MAXIMUM_TURN_RULES)) as Record<string, TurnRuleState>,
    uncountedSelections: value.uncountedSelections as number,
  };
}

function endedOf(value: unknown): EndedTurnRuleChecks | null {
  const checks = checksOf(value);
  if (checks === null || !isRecord(value)) return null;
  if (
    (value.provider !== "claude" && value.provider !== "codex") ||
    typeof value.providerSessionId !== "string" ||
    (value.endedBy !== "stop" && value.endedBy !== "next_prompt") ||
    !count(value.writtenPaths)
  )
    return null;
  return {
    ...checks,
    provider: value.provider,
    providerSessionId: value.providerSessionId,
    endedBy: value.endedBy,
    writtenPaths: value.writtenPaths as number,
  };
}

/** The turn check fields of a stored session; anything unreadable is left out. */
export function turnRuleCheckFields(parsed: Record<string, unknown>): TurnRuleCheckState {
  const running = checksOf(parsed.turnChecks);
  const paths =
    isRecord(parsed.turnChecks) && Array.isArray(parsed.turnChecks.paths)
      ? parsed.turnChecks.paths
          .filter((path): path is string => typeof path === "string")
          .slice(0, MAXIMUM_TURN_PATHS)
      : [];
  const ended = Array.isArray(parsed.endedTurnChecks)
    ? parsed.endedTurnChecks
        .map(endedOf)
        .filter((entry): entry is EndedTurnRuleChecks => entry !== null)
        .slice(-MAXIMUM_ENDED_TURNS)
    : [];
  return {
    ...(running === null ? {} : { turnChecks: { ...running, paths } }),
    ...(ended.length === 0 ? {} : { endedTurnChecks: ended }),
  };
}
