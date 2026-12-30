// ADR-0930: the resident compares new decision records with older ones. Nothing else in Lervo reads
// what a decision says against what earlier ones say: every other step starts from a header line
// the author wrote, so a change the author did not declare stayed unseen.
// ADR-1065: it runs in passes beside the full cycles, because it only waits for answers from the
// provider. Inside a cycle its pace followed how often cycles came, not how fast decisions are
// written, and most differences were found after their decision had merged.
import { resolve } from "node:path";

import {
  decisionChangeInWeb,
  decisionTextHash,
  olderDecisionRecords,
  openDecisionComparisonStore,
  readRelationWebStore,
  RELATION_WEB_STATE_PATH,
  type DecisionComparisonStore,
} from "@lervo/repository-knowledge";

import { PASS_MILLISECONDS, restBeforeNextCall, waitUnlessStopped } from "./beside-cycles-pace.js";
import {
  askAboutDecision,
  pickedPair,
  type AskedOutcome,
  type ComparedDecision,
  type DecisionComparisonRun,
} from "./decision-comparison-questions.js";
import {
  REQUEST_LIFETIME_MS,
  requestedDecisions,
  type SeenDecisionRequests,
} from "./decision-comparison-requests.js";
import {
  documentsMergedSince,
  mergedDecisionRecords,
  type MergedDecisionRecords,
} from "./decision-merged-records.js";
import { KNOWLEDGE_FOREGROUND_YIELD } from "./foreground-share.js";
import type {
  GovernedCallDeferral,
  InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import { relationWebAtHead } from "./relation-web-at-head.js";

/**
 * `requested` is a decision an agent just wrote, so it goes first: its answer has to come before
 * the merge. `backlog` is a merged record never compared.
 */
type DecisionComparisonLane = "requested" | "backlog";

/**
 * What a UTC day may spend. A requested decision may have all of it, and merged records nobody
 * asked about at most half (ADR-1121): with a share of their own they were compared while requested
 * decisions waited for the next day. A decision takes 1 to 11 calls, median 3.5 (60 decisions,
 * 2026-12-25).
 */
const CALLS_PER_DAY = { all: 480, backlog: 240 } as const;

/** Whether the day still has a call for a lane. */
function dayHasCall(store: DecisionComparisonStore, day: string, lane: DecisionComparisonLane) {
  const backlog = store.callsOn(day, "backlog");
  if (store.callsOn(day, "requested") + backlog >= CALLS_PER_DAY.all) return false;
  return lane === "requested" || backlog < CALLS_PER_DAY.backlog;
}

/** Why a pass asked nothing more. */
export type DecisionComparisonEnd =
  /** The repository has no decision record of its own file, and nobody asked about one. */
  | "no_records"
  | "none_due"
  /** Decisions are due, and the day's calls for them are spent. */
  | "budget_spent"
  | "time_spent"
  /** A checkout asked after the pass had read the requests; the next pass puts it in its order. */
  | "request_arrived"
  /** A call was put off for a reason a gap does not end; `deferral` names it. */
  | "deferred"
  /** The resident stops. */
  | "stopped"
  /** The relation web does not describe `HEAD` and could not be rebuilt. */
  | "relation_web_stale";

export interface DecisionComparisonPassResult {
  /** Calls that ran, those for merged records never compared, and those with no answer to read. */
  calls: number;
  backlogCalls: number;
  failed: number;
  /** Calls refused because another background call ran. */
  noGap: number;
  /** Decisions not fully compared when the pass ended; null when the pass read none. */
  openRequested: number | null;
  openBacklog: number | null;
  ended: DecisionComparisonEnd;
  deferral: GovernedCallDeferral | null;
  /** When a decision that has to wait comes due: a retry, or the next day's calls. */
  resumeAt: string | null;
}

/** An answer given for text the older record no longer has is asked again. */
function reopenChangedPairs(
  store: DecisionComparisonStore,
  { web, hashes }: MergedDecisionRecords,
): void {
  const paths = new Map([...hashes].map(([path, hash]) => [hash, path]));
  for (const { pair, olderHash } of store.changedPairs()) {
    const newer = paths.get(pair.record);
    if (newer !== undefined && decisionChangeInWeb(web, newer, pair.older)) continue;
    store.reopen(pair, olderHash);
  }
}

/**
 * Two drafts are not compared with each other while neither is merged. Once a draft merged, it is
 * also compared with the older records that joined the default branch after its own were picked.
 * When that commit is gone, its older records are picked again.
 */
async function compareWithRecordsMergedMeanwhile(
  store: DecisionComparisonStore,
  root: string,
  { web, hashes, revision }: MergedDecisionRecords,
): Promise<void> {
  const paths = new Map([...hashes].map(([path, hash]) => [hash, path]));
  for (const comparison of store.mergedDrafts()) {
    const path = paths.get(comparison.record)!;
    const joined = await documentsMergedSince(root, comparison.pickedBase!, revision);
    if (joined === null) {
      store.save({ ...comparison, path, pickedAt: null, pickedBase: null });
      continue;
    }
    const known = new Set(store.pairs(comparison.record).map(({ older }) => older));
    const added = olderDecisionRecords(web, path, (older) => hashes.has(older))
      .filter((older) => joined.has(older.path) && !known.has(older.path))
      .map((older) => pickedPair({ hashes }, comparison.record, older.path));
    store.save({ ...comparison, path, pickedBase: null }, added);
  }
}

/** A decision a lane may ask about; its text is read only when its turn comes. */
interface DueDecision {
  hash: string;
  /** Null when Git did not return the merged text the hash was made from. */
  load(): Promise<ComparedDecision | null>;
}

/** Merged records not compared yet, newest first. */
function backlogDecisions({ web, hashes, read }: MergedDecisionRecords): DueDecision[] {
  const documents = [...web.documents.values()]
    .filter((document) => document.adr !== null && !document.historical)
    .sort((left, right) => Number(right.adr) - Number(left.adr));
  return documents.flatMap(({ path, adr }) => {
    const hash = hashes.get(path);
    if (hash === undefined) return [];
    const load = async () => {
      const content = await read(path);
      return content === null || decisionTextHash(content, adr) !== hash
        ? null
        : { hash, path, adr, content };
    };
    return [{ hash, load }];
  });
}

/** What a pass works from: read once, so a pass describes one state of the default branch. */
interface ComparisonPass {
  run: DecisionComparisonRun;
  seen: SeenDecisionRequests;
  startedAt: number;
  due: Record<DecisionComparisonLane, readonly DueDecision[]>;
  /** Decisions whose merged text Git did not return; the next pass reads them again. */
  unread: Set<string>;
}

interface NextQuestion {
  lane: DecisionComparisonLane;
  decision: DueDecision;
}

interface NothingToAsk {
  ended: "none_due" | "budget_spent";
  resumeAt: string | null;
}

const utcDay = (at: Date) => at.toISOString().slice(0, 10);

function nextUtcDay(at: Date): string {
  return new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1),
  ).toISOString();
}

/** The first decision that may be asked about now: a requested one before any merged one. */
function nextQuestion({ run, due, unread }: ComparisonPass): NextQuestion | NothingToAsk {
  const now = run.context.now();
  const settled = run.store.settledRecords();
  const moments: string[] = [];
  let ended: NothingToAsk["ended"] = "none_due";
  for (const lane of ["requested", "backlog"] as const) {
    const open = due[lane].filter(({ hash }) => !settled.has(hash) && !unread.has(hash));
    if (open.length > 0 && !dayHasCall(run.store, utcDay(now), lane)) {
      ended = "budget_spent";
      moments.push(nextUtcDay(now));
      continue;
    }
    for (const decision of open) {
      const retryAt = run.store.comparison(decision.hash)?.retryAt ?? null;
      if (retryAt === null || Date.parse(retryAt) <= now.getTime()) return { lane, decision };
      moments.push(new Date(retryAt).toISOString());
    }
  }
  return { ended, resumeAt: moments.sort()[0] ?? null };
}

/** Why no further call may start, or null. Asked before every call. */
function endBeforeCall({ run, seen, startedAt }: ComparisonPass): DecisionComparisonEnd | null {
  if (run.context.signal.aborted) return "stopped";
  if (seen.arrived(run.store.requests())) return "request_arrived";
  return run.context.now().getTime() - startedAt >= PASS_MILLISECONDS ? "time_spent" : null;
}

/** Counts what a question came to; the rest it asks for, or null when it ends the pass. */
function takeOutcome(
  result: DecisionComparisonPassResult,
  store: DecisionComparisonStore,
  asked: AskedOutcome,
  { lane, day }: { lane: DecisionComparisonLane; day: string },
): number | null {
  if (asked.status === "deferred") {
    if (asked.reason === KNOWLEDGE_FOREGROUND_YIELD) {
      result.noGap += 1;
      return restBeforeNextCall("no_gap", 0);
    }
    result.deferral = asked.reason;
    return null;
  }
  if (asked.status !== "answered" && asked.status !== "failed") return 0;
  store.noteCall(day, lane);
  result.calls += 1;
  if (lane === "backlog") result.backlogCalls += 1;
  if (asked.status === "failed") result.failed += 1;
  return restBeforeNextCall(
    asked.status === "failed" ? "unanswered" : "answered",
    asked.answeredIn,
  );
}

async function askWhileDue(
  pass: ComparisonPass,
  result: DecisionComparisonPassResult,
  wait: (milliseconds: number, signal: AbortSignal) => Promise<void>,
): Promise<DecisionComparisonEnd> {
  const { context, store } = pass.run;
  let rest = 0;
  for (;;) {
    const ended = endBeforeCall(pass);
    if (ended !== null) return ended;
    const next = nextQuestion(pass);
    if ("ended" in next) {
      result.resumeAt = next.resumeAt;
      return next.ended;
    }
    if (rest > 0) {
      // Rests only before a call that will be made, then looks again: a request may have come.
      await wait(rest, context.signal);
      rest = 0;
      continue;
    }
    const compared = await next.decision.load();
    if (compared === null) {
      pass.unread.add(next.decision.hash);
      continue;
    }
    const day = utcDay(context.now());
    const asked = await askAboutDecision(pass.run, compared);
    const restFor = takeOutcome(result, store, asked, { lane: next.lane, day });
    if (restFor === null) return "deferred";
    rest = restFor;
  }
}

/** Reads what the pass works from, and settles what changed since the last one. */
async function preparePass(
  context: InstructionCaptureContext,
  store: DecisionComparisonStore,
  seen: SeenDecisionRequests,
  startedAt: Date,
): Promise<ComparisonPass | null> {
  const root = context.storage.paths.repositoryRoot;
  // Read before the web, so a pass that cannot have one leaves its retry to the clock, not to them.
  seen.look(store.requests());
  if (!(await relationWebAtHead(root, startedAt))) return null;
  const web = readRelationWebStore(resolve(root, RELATION_WEB_STATE_PATH));
  if (web === null) return null;
  const merged = await mergedDecisionRecords(root, web, store);
  reopenChangedPairs(store, merged);
  await compareWithRecordsMergedMeanwhile(store, root, merged);
  store.forgetDrafts(new Date(startedAt.getTime() - REQUEST_LIFETIME_MS).toISOString());
  const { revision: base, hashes, read } = merged;
  const requested = await requestedDecisions({ store, seen, root, merged: hashes, now: startedAt });
  return {
    run: { context, store, web: merged.web, hashes, base, read },
    seen,
    startedAt: startedAt.getTime(),
    due: {
      requested: requested.map((decision) => ({ hash: decision.hash, load: async () => decision })),
      backlog: backlogDecisions(merged),
    },
    unread: new Set(),
  };
}

/**
 * One pass over the decisions still to compare. It writes only the private comparison store: what
 * the answers change in a document is the author's edit, or the back-link step's inserted line once
 * the decision merged. Every answer is saved as it comes, so a pass cut short loses none.
 */
export async function runDecisionComparisonPass(
  context: InstructionCaptureContext,
  seen: SeenDecisionRequests,
  wait: (milliseconds: number, signal: AbortSignal) => Promise<void> = waitUnlessStopped,
): Promise<DecisionComparisonPassResult> {
  const startedAt = context.now();
  const result: DecisionComparisonPassResult = {
    calls: 0,
    backlogCalls: 0,
    failed: 0,
    noGap: 0,
    openRequested: null,
    openBacklog: null,
    ended: "relation_web_stale",
    deferral: null,
    resumeAt: null,
  };
  const store = openDecisionComparisonStore(context.storage.paths.repositoryRoot, "create", {
    now: startedAt,
  })!;
  try {
    const pass = await preparePass(context, store, seen, startedAt);
    if (pass === null) return result;
    const { due, run } = pass;
    result.ended =
      run.hashes.size === 0 && due.requested.length === 0
        ? "no_records"
        : await askWhileDue(pass, result, wait);
    const settled = store.settledRecords();
    const open = (decisions: readonly DueDecision[]) =>
      decisions.filter(({ hash }) => !settled.has(hash)).length;
    result.openRequested = open(due.requested);
    result.openBacklog = open(due.backlog);
    return result;
  } finally {
    store.close();
  }
}
