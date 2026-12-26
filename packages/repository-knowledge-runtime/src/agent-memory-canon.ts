import { setTimeout as sleep } from "node:timers/promises";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemoryCanonInstruction,
  agentMemoryCanonOneRuleInstruction,
  agentMemoryCanonOneRuleRequest,
  agentMemoryCanonRequest,
  agentMemoryCanonRuleParts,
  parseAgentMemoryCanonOneRuleResponse,
  parseAgentMemoryCanonResponse,
  sha256,
  type AgentMemoryCanonRule,
  type AgentMemoryCanonVerdict,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";

import {
  agentMemoryCanonDue,
  noteAgentMemoryCanonFailure,
  type AgentMemoryCanonDue,
} from "./agent-memory-canon-due.js";
import {
  nextAgentMemoryCanonQuestion,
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
  agentMemoryCanonMissing,
  agentMemoryCanonRuleKey,
  noteAgentMemoryCanonAgainst,
  noteAgentMemoryCanonConsistent,
  noteAgentMemoryCanonRules,
  readAgentMemoryCanonState,
  writeAgentMemoryCanonState,
  type AgentMemoryCanonState,
} from "./agent-memory-canon-state.js";
import { BESIDE_CYCLES_PURPOSE, KNOWLEDGE_FOREGROUND_YIELD } from "./foreground-share.js";
import {
  runGovernedCaptureCall,
  type GovernedCallDeferral,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import { readDeliverableKnowledgeRules } from "./knowledge-store-reads.js";

/**
 * ADR-0693 decision 3, "Against canon", in the knowledge resident, beside its full cycles
 * (ADR-0973). Every entry, whatever its kind, is judged once against each owner rule in force: a new
 * one alone, and a changed rule together with other entries it is asked about (ADR-0996). A contradicted entry gets a new version
 * that holds it back from delivery, naming the rules; one a rule change made consistent is released
 * the same way. A check that could not finish is never passed: it is recorded, retried after a
 * growing wait so it cannot starve the other entries, and the entry is delivered marked unchecked
 * until a check settles it.
 */
export const AGENT_MEMORY_CANON_STAGE = "agent_memory_canon_check";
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
  held: number;
  released: number;
  failed: number;
  /** Provider calls that ran, whatever they gave. */
  calls: number;
  /** Those of `calls` that asked about one rule for several entries, and the entries they carried. */
  oneRuleCalls: number;
  oneRuleEntries: number;
  /** Times a call was refused because another background call ran, and was asked again. */
  noGap: number;
  /** Entries still due a call when the pass ended. */
  due: number;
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
    .map((rule) => ({ ruleId: rule.ruleId, title: rule.title, text: rule.text }));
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

type Judged =
  /** One verdict for each entry asked about, null where the answer gave none for it. */
  | { status: "judged"; verdicts: (AgentMemoryCanonVerdict | null)[] }
  /** The call gave nothing to read about any entry. */
  | { status: "unanswered" }
  | { status: "deferred"; reason: GovernedCallDeferral }
  | { status: "stopped" };

const askedText = ({ stored: { entry } }: AgentMemoryCanonDue) => ({
  kind: entry.kind,
  subject: entry.subject,
  text: entry.text,
});

/** A question as its call sends and reads it. */
function wording(question: AgentMemoryCanonQuestion) {
  if (question.kind === "one_entry") {
    const { entry, rules } = question;
    const known = new Set(rules.map((rule) => rule.ruleId));
    return {
      asks: [entry.key, rules.map(agentMemoryCanonRuleKey)],
      systemPrompt: agentMemoryCanonInstruction,
      request: () => agentMemoryCanonRequest({ entry: askedText(entry), rules }),
      read: (value: unknown) => [parseAgentMemoryCanonResponse(value, known)],
    };
  }
  const { entries, rule } = question;
  return {
    asks: [entries.map((item) => item.key), agentMemoryCanonRuleKey(rule)],
    systemPrompt: agentMemoryCanonOneRuleInstruction,
    request: () => agentMemoryCanonOneRuleRequest({ entries: entries.map(askedText), rule }),
    read: (value: unknown) =>
      parseAgentMemoryCanonOneRuleResponse(value, entries.length, rule.ruleId),
  };
}

/**
 * Asks one question. A call the resident's stop cut short says nothing about its entries, so it is
 * told apart from one that failed.
 */
async function judge(pass: CanonPass, question: AgentMemoryCanonQuestion): Promise<Judged> {
  const { asks, systemPrompt, request, read } = wording(question);
  const call = await runGovernedCaptureCall({
    context: pass.context,
    call: {
      // The same question keeps its identity, so a deferred call is asked again as itself.
      captureId: `kcap_${sha256(JSON.stringify(asks)).slice(7, 31)}`,
      runPrefix: "memcanon",
      turnEventPrefix: "kmem",
      stage: AGENT_MEMORY_CANON_STAGE,
      purpose: BESIDE_CYCLES_PURPOSE,
    },
    systemPrompt,
    catalogEntries: [],
    sourceRevision: pass.digest,
    request: async () => request(),
  });
  if (call.status === "deferred") return { status: "deferred", reason: call.reason };
  if (call.status !== "assessed")
    return { status: pass.context.signal.aborted ? "stopped" : "unanswered" };
  try {
    return { status: "judged", verdicts: read(call.value) };
  } catch {
    return { status: "unanswered" };
  }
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
  const applied =
    hold === null && !held ? "written" : await applyVerdict(pass.store, stored, hold, now);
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
  if (hold !== null) result.held += 1;
  else if (held) result.released += 1;
}

/** Takes one verdict in; returns whether the entry still misses a rule this pass may ask about. */
async function takeVerdict(
  pass: CanonPass,
  item: AgentMemoryCanonDue,
  asked: readonly string[],
  verdict: AgentMemoryCanonVerdict | null,
): Promise<boolean> {
  const { state, rules, now } = pass;
  if (verdict === null) {
    noteAgentMemoryCanonFailure(state, item.key, now);
    pass.result.failed += 1;
    return false;
  }
  if (verdict.verdict === "contradicts") {
    const named = new Set(verdict.ruleIds);
    const against = asked.filter((key) => named.has(rules.get(key)!.ruleId));
    noteAgentMemoryCanonAgainst(state, item.key, against);
    await settle(pass, item, verdict.ruleIds);
    return false;
  }
  noteAgentMemoryCanonConsistent(state, item.key, asked);
  delete state.failed[item.key];
  const inForce = new Set(rules.keys());
  const held = agentMemoryCanonHeld(item.stored);
  item.missing = agentMemoryCanonMissing(state, item.key, held, inForce) ?? [];
  if (item.missing.length > 0) return true;
  if (pass.whole) await settle(pass, item, null);
  return false;
}

/**
 * Takes an answer in; returns the entries this pass asks nothing more about. An answer with nothing
 * to read tells no entry from another, so only the first of several is put off: the next call asks
 * about the others without it, and it is asked alone once its wait is over.
 */
async function takeAnswer(
  pass: CanonPass,
  question: AgentMemoryCanonQuestion,
  judged: Extract<Judged, { status: "judged" | "unanswered" }>,
): Promise<Set<AgentMemoryCanonDue>> {
  const alone = question.kind === "one_entry";
  const entries = alone ? [question.entry] : question.entries;
  const asked = (alone ? question.rules : [question.rule]).map(agentMemoryCanonRuleKey);
  const over = new Set<AgentMemoryCanonDue>();
  const verdicts = judged.status === "judged" ? judged.verdicts : [null];
  for (const [index, verdict] of verdicts.entries()) {
    const item = entries[index]!;
    if (!(await takeVerdict(pass, item, asked, verdict))) over.add(item);
  }
  return over;
}

/** How a call that did not end the pass ended, for the rest after it. */
function callEnd(judged: Judged): AgentMemoryCanonCallEnd {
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
    noGap: 0,
    due: 0,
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
  const all = agentMemoryCanonDue(state, entries, new Set(rules.keys()), now, reached);
  // The rule that held it is gone and every other rule agrees: released without a call.
  if (pass.whole)
    for (const item of all) if (item.missing.length === 0) await settle(pass, item, null);
  let due = all.filter((item) => item.missing.length > 0);
  const current = new Set(entries.map(agentMemoryCanonKey));
  const keep = () => writeAgentMemoryCanonState(root, state, current);
  await keep();
  let ended = endBeforeCall(pass, due.length);
  while (ended === null) {
    const question = nextAgentMemoryCanonQuestion(due, rules);
    const askedAt = context.now().getTime();
    const judged = await judge(pass, question);
    const took = context.now().getTime() - askedAt;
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
    if (due.length > 0) await wait(restBeforeNextCall(callEnd(judged), took), context.signal);
    ended = endBeforeCall(pass, due.length);
  }
  return { ...result, due: due.length, ended };
}
