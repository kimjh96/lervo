import {
  DECISION_COMPARISON_LIMITS,
  DECISION_COMPARISON_STAGE,
  DECISION_RECORD_TOO_LONG,
  decisionChangeDeclared,
  decisionConfirmInstruction,
  decisionConfirmRequest,
  decisionJudgeInstruction,
  decisionJudgeRequest,
  decisionPickInstruction,
  decisionPickRequest,
  decisionTextHash,
  olderDecisionRecords,
  parseDecisionConfirmation,
  parseDecisionJudgment,
  parseDecisionPick,
  relatedDecisionRecords,
  sha256,
  type DecisionComparison,
  type DecisionComparisonStore,
  type DecisionFinding,
  type DecisionPair,
  type DecisionRecordIdentity,
  type DecisionRecordText,
  type RelationWeb,
} from "@lervo/repository-knowledge";
import type { ProviderJsonRequest } from "@lervo/schemas";

import { DECISION_COMPARISON_PURPOSE } from "./foreground-share.js";
import {
  runGovernedCaptureCall,
  type GovernedCallDeferral,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";

/** A failed question waits this long, twice as long after each further failure, up to a day. */
const FIRST_RETRY_MS = 5 * 60 * 1_000;
const LONGEST_RETRY_MS = 24 * 60 * 60 * 1_000;

/** One decision to compare, with the hash that names it across branches and renumbering. */
export interface ComparedDecision extends DecisionRecordIdentity {
  hash: string;
}

export interface DecisionComparisonRun {
  context: InstructionCaptureContext;
  store: DecisionComparisonStore;
  web: RelationWeb;
  /** Decision hash of each record the default branch holds, by path. */
  hashes: ReadonlyMap<string, string>;
  /** The default branch's commit `web`, `hashes`, and `read` describe. */
  base: string;
  read(path: string): Promise<string | null>;
}

/**
 * What one question came to. `advanced` is a step that needed no call, and `stopped` a call the
 * resident's stop cut short: it says nothing about its decision, so nothing is kept of it.
 * `answeredIn` leaves out what comes before the question, as ADR-0991 does.
 */
export type AskedOutcome =
  | { status: "answered" | "failed"; answeredIn: number }
  | { status: "deferred"; reason: GovernedCallDeferral }
  | { status: "advanced" | "stopped" };

const unread = { olderQuote: "", newQuote: "" };

function fresh(decision: ComparedDecision, at: string): DecisionComparison {
  return {
    record: decision.hash,
    path: decision.path,
    pickedAt: null,
    leftOut: 0,
    calls: 0,
    tokens: 0,
    unmeasuredCalls: 0,
    failures: 0,
    reason: null,
    retryAt: null,
    updatedAt: at,
    toldAt: null,
    pickedBase: null,
  };
}

/**
 * Sends one question and saves its answer with the pairs it settled. An answer that breaks the
 * contract is a failed try with its reason, so the decision stays not compared.
 */
async function ask(
  run: DecisionComparisonRun,
  comparison: DecisionComparison,
  question: {
    systemPrompt: string;
    request: ProviderJsonRequest;
    names: string;
    read(value: unknown): { pairs: DecisionPair[]; pickedAt?: string };
  },
): Promise<AskedOutcome> {
  let askedAt: number | null = null;
  const identity = JSON.stringify([comparison.record, question.names, comparison.calls]);
  const call = await runGovernedCaptureCall({
    context: run.context,
    call: {
      captureId: `kcap_${sha256(identity).slice(7, 31)}`,
      runPrefix: "decision",
      turnEventPrefix: "kdec",
      stage: DECISION_COMPARISON_STAGE,
      purpose: DECISION_COMPARISON_PURPOSE,
    },
    systemPrompt: question.systemPrompt,
    catalogEntries: [],
    sourceRevision: comparison.record,
    request: async () => {
      askedAt = run.context.now().getTime();
      return question.request;
    },
  });
  if (call.status === "deferred") return { status: "deferred", reason: call.reason };
  if (call.status === "failed" && run.context.signal.aborted) return { status: "stopped" };
  const now = run.context.now();
  const answeredIn = askedAt === null ? 0 : now.getTime() - askedAt;
  const usage = call.status === "assessed" ? call.usage : null;
  const counted: DecisionComparison = {
    ...comparison,
    calls: comparison.calls + 1,
    tokens: comparison.tokens + (usage?.totalTokens ?? 0),
    unmeasuredCalls: comparison.unmeasuredCalls + (usage === null ? 1 : 0),
    updatedAt: now.toISOString(),
  };
  const failed = (reason: string): AskedOutcome => {
    const failures = comparison.failures + 1;
    const wait = Math.min(FIRST_RETRY_MS * 2 ** (failures - 1), LONGEST_RETRY_MS);
    run.store.save({
      ...counted,
      failures,
      reason,
      retryAt: new Date(now.getTime() + wait).toISOString(),
    });
    return { status: "failed", answeredIn };
  };
  if (call.status === "failed") return failed("provider_call_failed");
  let answer: { pairs: DecisionPair[]; pickedAt?: string };
  try {
    answer = question.read(call.value);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return failed("answer_breaks_contract");
  }
  run.store.save(
    {
      ...counted,
      failures: 0,
      reason: null,
      retryAt: null,
      pickedAt: answer.pickedAt ?? comparison.pickedAt,
    },
    answer.pairs,
  );
  return { status: "answered", answeredIn };
}

/** A pair still to be judged. */
export function pickedPair(
  run: Pick<DecisionComparisonRun, "hashes">,
  record: string,
  older: string,
): DecisionPair {
  return {
    record,
    older,
    olderHash: run.hashes.get(older)!,
    state: "picked",
    ...unread,
    why: "",
    toldAt: null,
  };
}

async function pick(
  run: DecisionComparisonRun,
  decision: ComparedDecision,
  comparison: DecisionComparison,
): Promise<AskedOutcome> {
  const older = olderDecisionRecords(run.web, decision.path, (path) => run.hashes.has(path)).filter(
    ({ path, adr }) => !decisionChangeDeclared(decision, { path, adr, content: "" }),
  );
  const listed: string[] = [];
  let characters = 0;
  for (const { path } of older) {
    characters += path.length;
    if (characters > DECISION_COMPARISON_LIMITS.listedCharacters) break;
    listed.push(path);
  }
  const picking = {
    ...comparison,
    leftOut: older.length - listed.length,
    pickedBase: run.hashes.get(decision.path) === decision.hash ? null : run.base,
  };
  const pickedAt = run.context.now().toISOString();
  const tooLong =
    Buffer.byteLength(decision.content, "utf8") > DECISION_COMPARISON_LIMITS.recordBytes;
  if (listed.length === 0 || tooLong) {
    const reason = tooLong ? DECISION_RECORD_TOO_LONG : null;
    run.store.save({ ...picking, pickedAt, reason, updatedAt: pickedAt });
    return { status: "advanced" };
  }
  const related = relatedDecisionRecords(decision, older);
  return ask(run, picking, {
    systemPrompt: decisionPickInstruction,
    names: "pick",
    request: decisionPickRequest({ document: decision.path, text: decision.content }, listed),
    read: (value) => ({
      pickedAt,
      pairs: [...new Set([...parseDecisionPick(value, new Set(listed)), ...related])].map((path) =>
        pickedPair(run, decision.hash, path),
      ),
    }),
  });
}

interface ReadablePair {
  pair: DecisionPair;
  older: DecisionRecordText;
}

/** Why no call reads a pair: its older record is out of force, or its text cannot be judged. */
interface UnreadPair {
  state: "unrelated" | "unknown";
  why: string;
}

/** An older record's merged text, or how its pair is settled without a call. */
async function olderText(
  run: DecisionComparisonRun,
  path: string,
): Promise<DecisionRecordText | UnreadPair> {
  const document = run.web.documents.get(path);
  if (document === undefined || document.historical || !run.hashes.has(path))
    return { state: "unrelated", why: "the older record is no longer in force" };
  const text = await run.read(path);
  if (text === null) return { state: "unknown", why: "the older record could not be read" };
  return Buffer.byteLength(text, "utf8") > DECISION_COMPARISON_LIMITS.recordBytes
    ? { state: "unknown", why: "the older record is too long to compare" }
    : { document: path, text };
}

/** `olderHash` names the text the answer was given for, so a later change asks the pair again. */
const settled = (
  run: DecisionComparisonRun,
  { pair, older }: ReadablePair,
  found: DecisionFinding,
  state: DecisionPair["state"],
): DecisionPair => ({
  ...pair,
  olderHash: decisionTextHash(older.text, run.web.documents.get(pair.older)?.adr ?? null),
  state,
  olderQuote: found.olderQuote,
  newQuote: found.newQuote,
  why: found.why,
});

/** Settles the pairs no call can read, and returns the texts of the others. */
async function readable(
  run: DecisionComparisonRun,
  comparison: DecisionComparison,
  pairs: readonly DecisionPair[],
): Promise<ReadablePair[]> {
  const texts = await Promise.all(
    pairs.map(async (pair) => ({ pair, older: await olderText(run, pair.older) })),
  );
  const unreadable = texts.flatMap(({ pair, older }) =>
    "state" in older ? [{ ...pair, ...unread, ...older }] : [],
  );
  if (unreadable.length > 0) run.store.save(comparison, unreadable);
  return texts.flatMap(({ pair, older }) => ("state" in older ? [] : [{ pair, older }]));
}

async function judge(
  run: DecisionComparisonRun,
  decision: ComparedDecision,
  comparison: DecisionComparison,
  picked: readonly DecisionPair[],
): Promise<AskedOutcome> {
  const batch: ReadablePair[] = [];
  let bytes = 0;
  for (const item of await readable(run, comparison, picked)) {
    bytes += Buffer.byteLength(item.older.text, "utf8");
    if (batch.length > 0 && bytes > DECISION_COMPARISON_LIMITS.judgedBytes) break;
    if (batch.push(item) === DECISION_COMPARISON_LIMITS.judged) break;
  }
  if (batch.length === 0) return { status: "advanced" };
  const newRecord = { document: decision.path, text: decision.content };
  const older = batch.map((item) => item.older);
  return ask(run, comparison, {
    systemPrompt: decisionJudgeInstruction,
    names: `judge ${older.map((record) => record.document).join(" ")}`,
    request: decisionJudgeRequest(newRecord, older),
    read(value) {
      const findings = parseDecisionJudgment(value, newRecord, older);
      return {
        pairs: batch.map((item) => {
          const found = findings.get(item.pair.older)!;
          return settled(
            run,
            item,
            found,
            found.verdict === "differs" ? "differs_once" : found.verdict,
          );
        }),
      };
    },
  });
}

async function confirm(
  run: DecisionComparisonRun,
  decision: ComparedDecision,
  comparison: DecisionComparison,
  once: DecisionPair,
): Promise<AskedOutcome> {
  const [item] = await readable(run, comparison, [once]);
  if (item === undefined) return { status: "advanced" };
  const newRecord = { document: decision.path, text: decision.content };
  return ask(run, comparison, {
    systemPrompt: decisionConfirmInstruction,
    names: `confirm ${once.older}`,
    request: decisionConfirmRequest(newRecord, item.older),
    read(value) {
      const found = parseDecisionConfirmation(value, newRecord, item.older);
      return { pairs: [settled(run, item, found, found.verdict)] };
    },
  });
}

/** Asks the next open question about one decision: its pick, then judgments, then confirmations. */
export async function askAboutDecision(
  run: DecisionComparisonRun,
  decision: ComparedDecision,
): Promise<AskedOutcome> {
  const comparison =
    run.store.comparison(decision.hash) ?? fresh(decision, run.context.now().toISOString());
  if (comparison.pickedAt === null) return pick(run, decision, comparison);
  const pairs = run.store.pairs(decision.hash);
  const picked = pairs.filter((pair) => pair.state === "picked");
  if (picked.length > 0) return judge(run, decision, comparison, picked);
  const once = pairs.find((pair) => pair.state === "differs_once");
  return once === undefined ? { status: "advanced" } : confirm(run, decision, comparison, once);
}
