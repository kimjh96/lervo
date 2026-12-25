// ADR-0930: the resident compares new decision records with older ones. Nothing else in Lervo reads
// what a decision says against what earlier ones say: every other step starts from a header line
// the author wrote, so a change the author did not declare stayed unseen.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";

import {
  DECISION_COMPARISON_STAGE,
  decisionChangeInWeb,
  decisionComparisonOpen,
  decisionTextHash,
  documentAdr,
  olderDecisionRecords,
  openDecisionComparisonStore,
  readRelationWebStore,
  RELATION_WEB_STATE_PATH,
  withProcessCostScope,
  type DecisionComparisonRequest,
  type DecisionComparisonStore,
} from "@lervo/repository-knowledge";

import {
  askAboutDecision,
  pickedPair,
  type ComparedDecision,
  type DecisionComparisonRun,
} from "./decision-comparison-questions.js";
import {
  documentsMergedSince,
  mergedDecisionRecords,
  type MergedDecisionRecords,
} from "./decision-merged-records.js";
import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import { relationWebAtHead } from "./relation-web-at-head.js";

const execute = promisify(execFile);

/**
 * What each lane may spend. `requested` is a decision an agent just wrote, so it goes first and
 * its answer has to come before the merge; `backlog` is a merged record never compared. A cycle
 * has room for the 11 calls that eight older records take, because the next cycle may start after
 * the merge (60 decisions took 1 to 11 calls, median 3.5, measured 2026-12-25). Records linked
 * under `Related:` come on top of the eight, so such a comparison can go on in the next cycle.
 */
const LANES = {
  requested: { callsPerCycle: 12, callsPerDay: 240 },
  backlog: { callsPerCycle: 1, callsPerDay: 240 },
} as const;

export type DecisionComparisonLane = keyof typeof LANES;

/** A request whose decision never merged, and its answers, are dropped after this long. */
const REQUEST_LIFETIME_MS = 30 * 24 * 60 * 60 * 1_000;

/**
 * - `no_records`: the repository has no decision record of its own file, so nothing is compared.
 * - `yielded`: an upgrade waits.
 * - `unavailable`: the relation web does not describe `HEAD` and could not be rebuilt.
 * - `failed`: the step threw; `message` names why, and the next cycle tries again.
 * - `completed`: `open` counts the lane's decisions still not fully compared, and `deferred` is
 *   whether admission or the day's budget ended the turn before them.
 */
export type DecisionComparisonStepResult =
  | { status: "no_records" | "yielded" }
  | { status: "unavailable"; code: "relation_web_stale" }
  | { status: "failed"; message: string }
  | { status: "completed"; calls: number; failed: number; open: number; deferred: boolean };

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

/**
 * The bytes a request named, from the object store every worktree shares; null when Git answers
 * that it has no such object. A Git that could not run throws, so the request waits for a cycle
 * that can read it.
 */
async function requestedText(root: string, blob: string): Promise<string | null> {
  try {
    const { stdout } = await execute("git", ["-C", root, "cat-file", "blob", blob], {
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    if (typeof (error as { code?: unknown }).code === "number") return null;
    throw error;
  }
}

/**
 * Requests whose record still stands at its path in its checkout first, then the others, each
 * oldest first. A record that was renamed or dropped leaves a request nobody may wait for; it is
 * only put last, because a checkout on another branch does not hold its record either.
 */
function standingRequestsFirst(store: DecisionComparisonStore): DecisionComparisonRequest[] {
  const requests = store.requests();
  const standing = new Set(
    requests.filter(({ checkout, path }) => existsSync(resolve(checkout, path))),
  );
  return [...standing, ...requests.filter((request) => !standing.has(request))];
}

/**
 * The decisions checkouts asked about. A request ends when its decision is on the default branch,
 * its checkout or its bytes are gone, or it is older than its lifetime.
 */
async function requestedDecisions(
  store: DecisionComparisonStore,
  root: string,
  mergedHashes: ReadonlyMap<string, string>,
  now: Date,
): Promise<ComparedDecision[]> {
  const merged = new Set(mergedHashes.values());
  const decisions = new Map<string, ComparedDecision>();
  for (const request of standingRequestsFirst(store)) {
    const content =
      now.getTime() - Date.parse(request.requestedAt) > REQUEST_LIFETIME_MS ||
      !existsSync(request.checkout)
        ? null
        : await requestedText(root, request.blob);
    const adr = content === null ? null : documentAdr(request.path, content);
    const hash = content === null || adr === null ? null : decisionTextHash(content, adr);
    if (content === null || hash === null || merged.has(hash)) {
      store.settleRequest(request);
      continue;
    }
    if (!decisions.has(hash)) decisions.set(hash, { hash, path: request.path, adr, content });
  }
  return [...decisions.values()];
}

/** Read before the web, so a cycle nobody asked anything of costs one small query. */
function hasRequests(root: string, now: Date): boolean {
  const store = openDecisionComparisonStore(root, "existing", { now });
  try {
    return store !== null && store.requests().length > 0;
  } finally {
    store?.close();
  }
}

/** A decision a lane may ask about; its text is read only when its turn comes. */
interface DueDecision {
  hash: string;
  /** Null when Git did not return the merged text the hash was made from. */
  load(): Promise<ComparedDecision | null>;
}

/** Merged records not compared yet, newest first. */
function* backlogDecisions({ web, hashes, read }: MergedDecisionRecords): Generator<DueDecision> {
  const documents = [...web.documents.values()]
    .filter((document) => document.adr !== null && !document.historical)
    .sort((left, right) => Number(right.adr) - Number(left.adr));
  for (const { path, adr } of documents) {
    const hash = hashes.get(path);
    if (hash === undefined) continue;
    yield {
      hash,
      async load() {
        const content = await read(path);
        return content === null || decisionTextHash(content, adr) !== hash
          ? null
          : { hash, path, adr, content };
      },
    };
  }
}

function comparisonDue(store: DecisionComparisonStore, hash: string): "open" | "settled" {
  return decisionComparisonOpen(store.comparison(hash), store.pairs(hash)) ? "open" : "settled";
}

async function runLane(
  run: DecisionComparisonRun,
  lane: DecisionComparisonLane,
  decisions: Iterable<DueDecision>,
  upgradeWaiting: () => Promise<boolean>,
): Promise<DecisionComparisonStepResult> {
  const { store, context } = run;
  const limits = LANES[lane];
  const result = { status: "completed" as const, calls: 0, failed: 0, open: 0, deferred: false };
  const settledBefore = store.settledRecords();
  for (const decision of decisions) {
    if (settledBefore.has(decision.hash)) continue;
    while (comparisonDue(store, decision.hash) === "open") {
      const retryAt = store.comparison(decision.hash)?.retryAt ?? null;
      const now = context.now();
      if (result.deferred || (retryAt !== null && Date.parse(retryAt) > now.getTime())) break;
      if (await upgradeWaiting()) return { status: "yielded" };
      const day = now.toISOString().slice(0, 10);
      if (result.calls >= limits.callsPerCycle || store.callsOn(day, lane) >= limits.callsPerDay) {
        result.deferred = true;
        break;
      }
      const compared = await decision.load();
      if (compared === null) break;
      const asked = await askAboutDecision(run, compared);
      if (asked === "deferred") result.deferred = true;
      if (asked === "answered" || asked === "failed") {
        store.noteCall(day, lane);
        result.calls += 1;
      }
      if (asked === "failed") result.failed += 1;
    }
    if (comparisonDue(store, decision.hash) === "open") result.open += 1;
  }
  return result;
}

interface DecisionComparisonStepInput {
  context: InstructionCaptureContext;
  lane: DecisionComparisonLane;
  upgradeWaiting: () => Promise<boolean>;
}

/**
 * One turn of one lane. It writes only the private comparison store: what the answers change in a
 * document is the author's edit, or the back-link step's inserted line once the decision merged.
 * A failure is told in the result: it keeps the decisions due and blocks nothing else in a cycle.
 */
export async function runDecisionComparisonStep(
  input: DecisionComparisonStepInput,
): Promise<DecisionComparisonStepResult> {
  return withProcessCostScope(DECISION_COMPARISON_STAGE, () => compareLane(input)).catch(
    (error: unknown) => ({ status: "failed", message: String(error) }),
  );
}

async function compareLane(
  input: DecisionComparisonStepInput,
): Promise<DecisionComparisonStepResult> {
  const { context, lane, upgradeWaiting } = input;
  const root = context.storage.paths.repositoryRoot;
  if (lane === "requested" && !hasRequests(root, context.now()))
    return { status: "completed", calls: 0, failed: 0, open: 0, deferred: false };
  if (!(await relationWebAtHead(root, context.now())))
    return { status: "unavailable", code: "relation_web_stale" };
  const web = readRelationWebStore(resolve(root, RELATION_WEB_STATE_PATH));
  if (web === null) return { status: "unavailable", code: "relation_web_stale" };
  const store = openDecisionComparisonStore(root, "create", { now: context.now() })!;
  try {
    const merged = await mergedDecisionRecords(root, web, store);
    if (merged.hashes.size === 0 && lane === "backlog") return { status: "no_records" };
    reopenChangedPairs(store, merged);
    await compareWithRecordsMergedMeanwhile(store, root, merged);
    store.forgetDrafts(new Date(context.now().getTime() - REQUEST_LIFETIME_MS).toISOString());
    const decisions =
      lane === "requested"
        ? (await requestedDecisions(store, root, merged.hashes, context.now())).map((decision) => ({
            hash: decision.hash,
            load: () => Promise.resolve(decision),
          }))
        : backlogDecisions(merged);
    const { revision: base, hashes, read } = merged;
    return await runLane(
      { context, store, web: merged.web, hashes, base, read },
      lane,
      decisions,
      upgradeWaiting,
    );
  } finally {
    store.close();
  }
}
