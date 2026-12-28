// Which owner rules a turn's writes were checked against (pli_c15a8772; delivery, "Rules a turn's
// writes were checked against"): one line per write the pre-tool hook checked or could not check,
// and the record those lines make once the turn ended. Pure: the files are
// `terminal-turn-rules-record.ts`.
import {
  KNOWLEDGE_NAMED_DELIVERY,
  knowledgeRuleDeliveredToken,
  knowledgeRuleUnscoped,
  knowledgeScopeMatch,
  sha256,
  type KnowledgeDeliveryTrigger,
  type KnowledgeRuleProfile,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import type {
  KnowledgeTurnRuleMissing,
  KnowledgeTurnRulesChecked,
} from "@lervo/repository-knowledge-runtime";

import type { WritesUnderRules } from "./terminal-held-rules.js";

/** `held`, or why the session did not hold a rule in full when a write its scope selects ran. */
export type TurnRuleState = "held" | KnowledgeTurnRuleMissing;

/** One write of the turn: checked, with each rule its path scope selects, or run unchecked. */
export type TurnWriteLine = {
  at: string;
  adapter: TerminalIntegrationProvider;
  sessionDigest: string;
  agentId: string | null;
} & (
  { version: number; paths: string[]; rules: Record<string, TurnRuleState> } | { unchecked: number }
);

/** Rules one record names; the rest are counted in `uncountedRules`. */
export const MAXIMUM_TURN_RULES = 64;

const ACTOR = { role: null, phase: null } as const;

/** Whether the session held `rule` in full: its current text, never a title line or an ID. */
export function turnRuleState(
  rule: KnowledgeRuleProfile,
  delivered: Readonly<Record<string, string>>,
): TurnRuleState {
  const received = delivered[rule.ruleId];
  if (received === undefined) return "not_received";
  // A rule named by ID, whatever its text was then, was never held in full.
  if (received.startsWith(KNOWLEDGE_NAMED_DELIVERY)) return "title_only";
  if (received !== knowledgeRuleDeliveredToken(rule)) return "older_text";
  // A dormant or `reference` rule is delivered by its title line, which the set cannot tell apart.
  return rule.state === "dormant" || rule.weight === "reference" ? "title_only" : "held";
}

/** The rules a write selects by the scope they name: never a rule with no narrower scope. */
function selectedBy(
  rules: readonly KnowledgeRuleProfile[],
  trigger: KnowledgeDeliveryTrigger,
): KnowledgeRuleProfile[] {
  return rules.filter(
    (rule) =>
      rule.state !== "superseded" &&
      rule.state !== "retired" &&
      !knowledgeRuleUnscoped(rule.scope) &&
      knowledgeScopeMatch(rule, trigger, ACTOR) !== null,
  );
}

/**
 * Whether a rule that comes whole for an edited file is still to reach the session: one for editing
 * any file, or with `anyPath` also one for editing the files its paths name, whichever they are.
 */
export function editRulesAwaited(
  rules: readonly KnowledgeRuleProfile[],
  delivered: Readonly<Record<string, string>>,
  anyPath: boolean,
): boolean {
  const awaited = rules.filter(
    (rule) =>
      rule.state !== "dormant" &&
      rule.weight !== "reference" &&
      turnRuleState(rule, delivered) !== "held",
  );
  const edited: KnowledgeDeliveryTrigger = { kind: "written", paths: [] };
  if (selectedBy(awaited, edited).length > 0) return true;
  if (!anyPath) return false;
  return awaited
    .filter((rule) => rule.scope.paths.length > 0)
    .some((rule) => {
      const withoutPaths = { ...rule, scope: { ...rule.scope, paths: [] } };
      return (
        rule.state !== "superseded" &&
        rule.state !== "retired" &&
        knowledgeScopeMatch(withoutPaths, edited, ACTOR) !== null
      );
    });
}

/**
 * The line for writes that ran, or null when there are none: each rule the writes select, held when
 * `delivered` holds it in full. For a call that is the set before its answer: text the answer
 * itself carries reaches the model after the call was written, so it does not count.
 */
export function checkedWriteLine(input: {
  rules: readonly KnowledgeRuleProfile[];
  triggers: readonly KnowledgeDeliveryTrigger[];
  delivered: Readonly<Record<string, string>>;
  version: number;
  adapter: TerminalIntegrationProvider;
  providerSessionId: string;
  agentId: string | null;
  now: Date;
}): TurnWriteLine | null {
  const writes = input.triggers.filter(
    (trigger) => trigger.kind === "write" || trigger.kind === "written",
  );
  if (writes.length === 0) return null;
  const rules: Record<string, TurnRuleState> = {};
  for (const write of writes)
    for (const rule of selectedBy(input.rules, write))
      if (rules[rule.ruleId] === undefined || rules[rule.ruleId] === "held")
        rules[rule.ruleId] = turnRuleState(rule, input.delivered);
  return {
    at: input.now.toISOString(),
    adapter: input.adapter,
    sessionDigest: sha256(input.providerSessionId),
    agentId: input.agentId,
    version: input.version,
    // A possible write selects its rules, but names paths it may never write (ADR-0860).
    paths: [
      ...new Set(
        writes.flatMap((write) =>
          write.kind === "write" && write.possible === true ? [] : write.paths,
        ),
      ),
    ],
    rules,
  };
}

/** The lines for files a look at the checkout found, one for each set of rules they were written under. */
export function foundWriteLines(
  input: Omit<Parameters<typeof checkedWriteLine>[0], "triggers" | "delivered"> & {
    found: readonly WritesUnderRules[];
  },
): TurnWriteLine[] {
  return input.found.flatMap(({ paths, delivered }) => {
    const line = checkedWriteLine({ ...input, delivered, triggers: [{ kind: "written", paths }] });
    return line === null ? [] : [line];
  });
}

/**
 * The line for writes that ran without a check, because their hook did not finish; a call that
 * may write (ADR-0860) counts, since what it wrote went unchecked as well.
 */
export function uncheckedWriteLine(input: {
  calls: readonly { kind: string }[];
  adapter: TerminalIntegrationProvider;
  providerSessionId: string;
  now: Date;
}): TurnWriteLine | null {
  const unchecked = input.calls.filter((call) => call.kind === "write").length;
  if (unchecked === 0) return null;
  return {
    at: input.now.toISOString(),
    adapter: input.adapter,
    sessionDigest: sha256(input.providerSessionId),
    agentId: null,
    unchecked,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const RULE_STATES = new Set<unknown>(["held", "not_received", "older_text", "title_only"]);

/** One stored line, or null when it does not read; such a line counts nothing. */
export function parseTurnWriteLine(text: string): TurnWriteLine | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !isRecord(value) ||
    typeof value.at !== "string" ||
    (value.adapter !== "claude" && value.adapter !== "codex") ||
    typeof value.sessionDigest !== "string" ||
    (value.agentId !== null && typeof value.agentId !== "string")
  )
    return null;
  const base = {
    at: value.at,
    adapter: value.adapter as TerminalIntegrationProvider,
    sessionDigest: value.sessionDigest,
    agentId: value.agentId as string | null,
  };
  if (Number.isSafeInteger(value.unchecked) && (value.unchecked as number) > 0)
    return { ...base, unchecked: value.unchecked as number };
  if (
    !Number.isSafeInteger(value.version) ||
    !Array.isArray(value.paths) ||
    !value.paths.every((path) => typeof path === "string") ||
    !isRecord(value.rules) ||
    !Object.values(value.rules).every((state) => RULE_STATES.has(state))
  )
    return null;
  return {
    ...base,
    version: value.version as number,
    paths: value.paths as string[],
    rules: value.rules as Record<string, TurnRuleState>,
  };
}

/**
 * The record an ended turn's lines make, or null when none reads. A rule missing at any write is
 * missing for the turn, with the first reason found; rules beyond `MAXIMUM_TURN_RULES` are counted.
 */
export function endedTurnRecord(
  lines: readonly TurnWriteLine[],
  endedBy: KnowledgeTurnRulesChecked["endedBy"],
): KnowledgeTurnRulesChecked | null {
  const first = lines[0];
  if (first === undefined) return null;
  const rules = new Map<string, TurnRuleState>();
  const uncounted = new Set<string>();
  const paths = new Set<string>();
  let agentId: string | null = null;
  let version = 0;
  let uncheckedWrites = 0;
  for (const line of lines) {
    agentId = line.agentId ?? agentId;
    if ("unchecked" in line) {
      uncheckedWrites += line.unchecked;
      continue;
    }
    version = line.version;
    for (const path of line.paths) paths.add(path);
    for (const [ruleId, state] of Object.entries(line.rules)) {
      const earlier = rules.get(ruleId);
      if (earlier === undefined && rules.size >= MAXIMUM_TURN_RULES) uncounted.add(ruleId);
      else if (earlier === undefined || earlier === "held") rules.set(ruleId, state);
    }
  }
  const entries = [...rules];
  return {
    sessionDigest: first.sessionDigest,
    agentId,
    adapter: first.adapter,
    turnDigest: sha256(`${first.sessionDigest}\0turn:${first.at}`),
    endedBy,
    version,
    writtenPaths: paths.size,
    uncheckedWrites,
    heldRuleIds: entries.filter(([, state]) => state === "held").map(([ruleId]) => ruleId),
    missingRules: entries.flatMap(([itemId, state]) =>
      state === "held" ? [] : [{ itemId, reason: state }],
    ),
    uncountedRules: uncounted.size,
  };
}
