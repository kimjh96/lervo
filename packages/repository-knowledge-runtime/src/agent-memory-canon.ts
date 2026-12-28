import { setTimeout as sleep } from "node:timers/promises";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemoryCanonRuleParts,
  replacedPartsNote,
  type AgentMemoryCanonRule,
  type AgentMemoryCanonVerdict,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";

import { askAgainstCanon, type AgainstCanonJudged } from "./agent-memory-canon-call.js";
import {
  agentMemoryCanonDue,
  noteAgentMemoryCanonFailure,
  refreshAgentMemoryCanonDue,
  type AgentMemoryCanonDue,
} from "./agent-memory-canon-due.js";
import {
  agentMemoryCanonCarried,
  agentMemoryCanonMostEntries,
  nextAgentMemoryCanonQuestion,
  noteAgentMemoryCanonMostEntries,
  type AgentMemoryCanonQuestion,
} from "./agent-memory-canon-question.js";
import { restBeforeNextCall, type AgentMemoryCanonCallEnd } from "./agent-memory-canon-pace.js";
import { readLastReached } from "./agent-memory-reached.js";
import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import {
  agentMemoryCanonHeld,
  agentMemoryCanonKey,
  agentMemoryCanonRuleKey,
  noteAgentMemoryCanonAgainst,
  noteAgentMemoryCanonConsistent,
  noteAgentMemoryCanonRules,
  noteAgentMemoryCanonSuspected,
  readAgentMemoryCanonState,
  writeAgentMemoryCanonState,
  type AgentMemoryCanonState,
} from "./agent-memory-canon-state.js";
import { KNOWLEDGE_FOREGROUND_YIELD } from "./foreground-share.js";
import {
  type GovernedCallDeferral,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import { readDeliverableKnowledgeRules } from "./knowledge-store-reads.js";

/** A pass reads the entries once; the next reads again, so new and just delivered ones come first. */
const PASS_MILLISECONDS = 5 * 60_000;

/** Why a pass asked nothing more. */
export type AgentMemoryCanonEnd =
  | "none_due"
  | "time_spent"
  /** A call was put off for a reason a gap does not end; `deferral` names it. */
  | "deferred"
  /** The resident stops. */
  | "stopped";

export interface AgentMemoryCanonResult {
  /** Entries this pass settled against every rule in force. */
  checked: number;
  /** Entries this pass began to hold; one that stays held for the same rules is not counted. */
  held: number;
  released: number;
  failed: number;
  /** Provider calls that ran, whatever they gave. */
  calls: number;
  /** Those of `calls` that asked about one rule for several entries, and the entries they carried. */
  oneRuleCalls: number;
  oneRuleEntries: number;
  /** Contradictions the one-rule calls gave, each left to a question about its entry alone. */
  suspected: number;
  /** Suspicions, of this pass or an earlier one, that question confirmed. */
  confirmed: number;
  /** Suspicions it did not. */
  cleared: number;
  /** Those of `calls` that gave no verdict on any entry they carried. */
  unanswered: number;
  /** Times a call was refused because another background call ran, and was asked again. */
  noGap: number;
  /** Entries still due a call when the pass ended. */
  due: number;
  /** Entries no call asks about until an agent reads them: dormant, or unread for long (ADR-1078). */
  waiting: number;
  ended: AgentMemoryCanonEnd;
  deferral: GovernedCallDeferral | null;
}

/** Writes the hold or release a verdict asks for, onto the version that was checked only. */
async function applyVerdict(
  store: KnowledgeStoreStorage,
  stored: StoredAgentMemory,
  heldAgainstCanon: NonNullable<AgentMemoryEntry["heldAgainstCanon"]> | null,
  now: Date,
): Promise<"written" | "superseded" | "refused"> {
  try {
    const recorded = await recordAgentMemory(store, {
      entry: { ...stored.entry, heldAgainstCanon, recordedAt: now.toISOString() },
      // The entry's evidence was checked when it was written; holding it changes no evidence.
      checkEvidence: async () => ({ verdict: "verified" }),
      // A newer version the agent wrote meanwhile is checked on its own, never overwritten.
      expectedContentHash: stored.contentHash,
    });
    return recorded.outcome === "recorded" ? "written" : "superseded";
  } catch (error) {
    if (!(error instanceof AgentMemoryError)) throw error;
    return error.code === "agent_memory_superseded" ? "superseded" : "refused";
  }
}

/** The rules in force as the check sends them, by key, and why they are not all of them. */
async function canonRules(store: KnowledgeStoreStorage, root: string) {
  const read = await readDeliverableKnowledgeRules(store, root);
  const active = read.rules
    .filter((rule) => rule.state === "active")
    .map((rule) => ({
      ruleId: rule.ruleId,
      title: rule.title,
      text: `${rule.text}${replacedPartsNote(rule.replacedParts)}`,
    }));
  const rules = new Map<string, AgentMemoryCanonRule>(
    agentMemoryCanonRuleParts(active)
      .flat()
      .map((rule) => [agentMemoryCanonRuleKey(rule), rule]),
  );
  const gap =
    read.unreadable.length > 0
      ? ("rules_unreadable" as const)
      : rules.size < active.length
        ? ("rules_over_cap" as const)
        : null;
  return { digest: read.ruleSetDigest, rules, unreadable: read.unreadable, gap };
}

interface CanonPass {
  context: InstructionCaptureContext;
  store: KnowledgeStoreStorage;
  state: AgentMemoryCanonState;
  digest: string;
  rules: ReadonlyMap<string, AgentMemoryCanonRule>;
  /** No consistent verdict settles while a rule in force is one no call can carry or read. */
  whole: boolean;
  now: Date;
  result: AgentMemoryCanonResult;
}

/** Whether the entry is held for exactly these rules already. */
function heldFor({ entry }: StoredAgentMemory, ruleIds: readonly string[] | null): boolean {
  const before = new Set(entry.heldAgainstCanon?.ruleIds ?? []);
  const now = new Set(ruleIds ?? []);
  return now.size > 0 && now.size === before.size && [...now].every((rule) => before.has(rule));
}

/** Writes what an entry's checks ask for, and counts it as settled only once that is written. */
async function settle(
  pass: CanonPass,
  { stored, key }: AgentMemoryCanonDue,
  ruleIds: string[] | null,
): Promise<void> {
  const { state, result, now } = pass;
  const held = agentMemoryCanonHeld(stored);
  const hold =
    ruleIds === null ? null : { ruleIds, ruleSetDigest: pass.digest, checkedAt: now.toISOString() };
  const stands = heldFor(stored, ruleIds) || (hold === null && !held);
  const applied = stands ? "written" : await applyVerdict(pass.store, stored, hold, now);
  if (applied === "refused") {
    // Asked again later: a hold or release that was not written is a check that did not finish.
    delete state.judged[key];
    noteAgentMemoryCanonFailure(state, key, now);
    result.failed += 1;
    return;
  }
  delete state.failed[key];
  // A newer version superseded the one checked; it is checked on its own, not counted here.
  if (applied === "superseded") return;
  result.checked += 1;
  if (stands) return;
  if (hold !== null) result.held += 1;
  else result.released += 1;
}

/** Takes one verdict in; returns whether the entry still misses a rule this pass may ask about. */
async function takeVerdict(
  pass: CanonPass,
  item: AgentMemoryCanonDue,
  asked: readonly string[],
  /** Whether the call carried other entries too, so a contradiction is only a suspicion. */
  shared: boolean,
  verdict: AgentMemoryCanonVerdict | null,
): Promise<boolean> {
  const { state, rules, now, result } = pass;
  const inForce = new Set(rules.keys());
  if (verdict === null) {
    noteAgentMemoryCanonFailure(state, item.key, now);
    result.failed += 1;
    return false;
  }
  const settlesSuspicion = item.suspected.some((key) => asked.includes(key));
  if (verdict.verdict === "contradicts") {
    const named = new Set(verdict.ruleIds);
    const against = asked.filter((key) => named.has(rules.get(key)!.ruleId));
    if (shared) {
      noteAgentMemoryCanonSuspected(state, item.key, against);
      refreshAgentMemoryCanonDue(state, item, inForce);
      result.suspected += 1;
      return true;
    }
    if (settlesSuspicion) result.confirmed += 1;
    noteAgentMemoryCanonAgainst(state, item.key, against);
    await settle(pass, item, verdict.ruleIds);
    return false;
  }
  if (settlesSuspicion) result.cleared += 1;
  noteAgentMemoryCanonConsistent(state, item.key, asked);
  delete state.failed[item.key];
  refreshAgentMemoryCanonDue(state, item, inForce);
  if (item.missing.length > 0) return true;
  if (pass.whole) await settle(pass, item, null);
  return false;
}

/**
 * Takes an answer in; returns the entries this pass asks nothing more about. A call without a verdict
 * tells no entry from another, so none of several is put off: the next call carries fewer,
 * until the entry that costs the others their answer is the only one in a call and is put off by
 * itself, whichever way the call asked.
 */
async function takeAnswer(
  pass: CanonPass,
  question: AgentMemoryCanonQuestion,
  judged: Extract<AgainstCanonJudged, { status: "judged" | "unanswered" }>,
): Promise<Set<AgentMemoryCanonDue>> {
  const entries = agentMemoryCanonCarried(question);
  const answered = judged.status === "judged";
  noteAgentMemoryCanonMostEntries(pass.state, question, answered);
  if (!answered) pass.result.unanswered += 1;
  if (!answered && entries.length > 1) return new Set();
  const rules = question.kind === "one_entry" ? question.rules : [question.rule];
  const asked = rules.map(agentMemoryCanonRuleKey);
  const shared = question.kind === "one_rule";
  const over = new Set<AgentMemoryCanonDue>();
  const verdicts = answered ? judged.verdicts : [null];
  for (const [index, verdict] of verdicts.entries()) {
    const item = entries[index]!;
    if (!(await takeVerdict(pass, item, asked, shared, verdict))) over.add(item);
  }
  return over;
}

/** How a call that did not end the pass ended, for the rest after it. */
function callEnd(judged: AgainstCanonJudged): AgentMemoryCanonCallEnd {
  if (judged.status === "deferred") return "no_gap";
  return judged.status === "judged" ? "answered" : "unanswered";
}

function countCall(result: AgentMemoryCanonResult, question: AgentMemoryCanonQuestion): void {
  result.calls += 1;
  if (question.kind === "one_entry") return;
  result.oneRuleCalls += 1;
  result.oneRuleEntries += question.entries.length;
}

/** Why no further call may start, or null when one may. */
function endBeforeCall(pass: CanonPass, due: number): AgentMemoryCanonEnd | null {
  const { context, now } = pass;
  if (context.signal.aborted) return "stopped";
  if (due === 0) return "none_due";
  return context.now().getTime() - now.getTime() >= PASS_MILLISECONDS ? "time_spent" : null;
}

/** Waits, or returns at once when the resident stops. */
async function waitUnlessStopped(milliseconds: number, signal: AbortSignal): Promise<void> {
  await sleep(milliseconds, undefined, { signal }).catch((error: unknown) => {
    if (!signal.aborted) throw error;
  });
}

/**
 * ADR-0693 decision 3, "Against canon", in the knowledge resident, beside its full cycles
 * (ADR-0973). Every entry an agent reads, whatever its kind, is judged once against each owner rule
 * in force, and one nobody reads waits for a reader (ADR-1078): a new
 * one alone, and a changed rule together with other entries it is asked about (ADR-0996), whose
 * contradictions are asked about alone before they count (ADR-1062). A contradicted entry gets a new
 * version that holds it back from delivery, naming the rules; one a rule change made consistent is
 * released the same way. A check that could not finish is never passed: it is recorded, retried after
 * a growing wait so it cannot starve the other entries, and the entry is delivered marked unchecked
 * until a check settles it.
 *
 * One pass: judges entries due a check, one call after another with the rest `restBeforeNextCall`
 * gives, until one of `AgentMemoryCanonEnd`. Each answer is kept before the next call starts, so an
 * error or a killed process loses at most one.
 */
export async function checkAgentMemoryAgainstCanon(
  context: InstructionCaptureContext,
  store: KnowledgeStoreStorage,
  wait: (milliseconds: number, signal: AbortSignal) => Promise<void> = waitUnlessStopped,
): Promise<AgentMemoryCanonResult> {
  const root = context.storage.paths.repositoryRoot;
  const now = context.now();
  const read = await canonRules(store, root);
  const { digest, rules, gap } = read;
  const state = await readAgentMemoryCanonState(root);
  noteAgentMemoryCanonRules(state, read);
  const result: AgentMemoryCanonResult = {
    checked: 0,
    held: 0,
    released: 0,
    failed: 0,
    calls: 0,
    oneRuleCalls: 0,
    oneRuleEntries: 0,
    suspected: 0,
    confirmed: 0,
    cleared: 0,
    unanswered: 0,
    noGap: 0,
    due: 0,
    waiting: 0,
    ended: "none_due",
    deferral: null,
  };
  const pass: CanonPass = {
    context,
    store,
    state,
    digest,
    rules,
    whole: gap === null,
    now,
    result,
  };
  const entries = (await readAgentMemory(store, null)).entries;
  const reached = await readLastReached(root, store, new Set(entries.map((item) => item.itemId)));
  const inForce = new Set(rules.keys());
  const { due: all, waiting } = agentMemoryCanonDue(state, entries, inForce, now, reached);
  result.waiting = waiting;
  // The rule that held it is gone and every other rule agrees: released without a call.
  if (pass.whole)
    for (const item of all) if (item.missing.length === 0) await settle(pass, item, null);
  let due = all.filter((item) => item.missing.length > 0);
  const current = new Set(entries.map(agentMemoryCanonKey));
  const keep = () => writeAgentMemoryCanonState(root, state, current);
  await keep();
  let ended = endBeforeCall(pass, due.length);
  while (ended === null) {
    const question = nextAgentMemoryCanonQuestion(due, rules, agentMemoryCanonMostEntries(state));
    const { judged, answeredIn } = await askAgainstCanon(context, digest, question);
    if (judged.status === "deferred" && judged.reason !== KNOWLEDGE_FOREGROUND_YIELD) {
      result.deferral = judged.reason;
      ended = "deferred";
      break;
    }
    if (judged.status === "deferred") result.noGap += 1;
    else countCall(result, question);
    if (judged.status === "judged" || judged.status === "unanswered") {
      const over = await takeAnswer(pass, question, judged);
      due = due.filter((item) => !over.has(item));
      await keep();
    }
    if (due.length > 0) await wait(restBeforeNextCall(callEnd(judged), answeredIn), context.signal);
    ended = endBeforeCall(pass, due.length);
  }
  return { ...result, due: due.length, ended };
}
