// ADR-0738, "A session with no next turn", as ADR-0745 changed it: the knowledge resident judges
// a turn its `Stop` left `unchecked`, whether or not a turn runs. While one runs, its calls are
// admitted one at a time outside the foreground share's class order and never take the share; with
// none running, under the idle two-call limit of ADR-0675. One turn per run, oldest first, and a
// resident cycle runs it until none is due (ADR-0773); a call that is deferred leaves the turn
// unchecked for a later run or the session's next `Stop`, and names why the host held it. An
// entry a `Stop` wrote meanwhile, judged or given `heldBy` or `afterHold`, is never overwritten. A
// turn judged for promises is judged against its agent's records open when it ended (ADR-0747).
// A held turn's correction its second `Stop` left unchecked is judged the same way, in its turn's
// place in the order, and written onto every entry it speaks for at once (ADR-0764). A target
// whose words cannot be read spends one attempt, as `transcript_unreadable` when the file names
// nothing or `transcript_read_failed` when the read failed in a way that can pass, and the drain
// goes on to the next target instead of stopping on it (ADR-0852).
import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import {
  canonicalJson,
  sha256,
  TURN_PROMISE_REQUIREMENT,
  type OwnerRuleTurnEvidence,
  type OwnerRuleTurnSubject,
} from "@lervo/repository-knowledge";

import { recordedInstructions } from "./agent-instruction-subjects.js";
import {
  runGovernedCaptureCall,
  type InstructionCaptureAssessmentCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import type { PromiseWork, RuleSendBackTurnPart } from "./owner-rule-send-back-record.js";
import { judgedTurnWords, sendBackTurnJudgment } from "./owner-rule-send-back.js";
import { writeJudgedCorrection } from "./owner-rule-turn-correction.js";
import {
  readTurnTranscriptOutcome,
  turnJudgmentEvidence,
  type TurnTranscript,
  type TurnTranscriptRead,
} from "./owner-rule-turn-evidence.js";
import {
  judgedTurnEntry,
  judgeOwnerRuleTurn,
  type OwnerRuleTurnAsk,
  type OwnerRuleTurnJudgment,
} from "./owner-rule-turn-judge.js";
import {
  readTurnJudgmentRecord,
  writeTurnJudgments,
  type TurnJudgmentEntry,
  type TurnJudgmentViolation,
} from "./owner-rule-turn-judgments.js";
import {
  promiseWork,
  recordedRules,
  residentTarget,
  turnReadings,
  type ResidentTarget,
} from "./owner-rule-turn-rejudge-target.js";
import {
  agentWrittenRecords,
  turnWrittenRecords,
  type TurnWrittenRecord,
} from "./owner-rule-turn-written-records.js";
import { agentOpenWorkRecords } from "./turn-promise-open-work.js";

export const OWNER_RULE_TURN_JUDGMENT_STAGE = "owner_rule_turn_judgment";
/** Why the host held a resident call back (ADR-0773), as the governed call names it. */
export type OwnerRuleTurnHold = Extract<
  InstructionCaptureAssessmentCall,
  { status: "deferred" }
>["reason"];

/**
 * `judgments_unreadable`: the record exists and cannot be read, so no turn is judged or written.
 * `unavailable`: the rules, the agent's instructions, or its work records could not be read, which no other
 * target would read either. A `deferred` result names `hold` when the host held a call back;
 * without it the judgment ran and did not settle, or a `Stop` changed the entry meanwhile.
 * `unreadable`: the target's words could not be read, so no call was made and one attempt was
 * spent on it, unless a `Stop` changed the entry meanwhile and a later cycle reads it again;
 * `failed` says whether the read failed in a way that can pass, with its error code.
 */
export type OwnerRuleTurnRejudgeResult =
  | { status: "idle" | "unavailable" | "judgments_unreadable" }
  | { status: "judged"; turnKey: string }
  | { status: "deferred"; turnKey: string; hold?: OwnerRuleTurnHold }
  | { status: "unreadable"; turnKey: string; failed: boolean; code: string | null };

/** One resident call's answer: `deferred` when the host held it back, `attempted` when it ran. */
export type OwnerRuleTurnResidentAnswer =
  | { status: "answered"; value: unknown }
  | { status: "failed" }
  | { status: "deferred"; hold?: OwnerRuleTurnHold };

export type OwnerRuleTurnResidentAsk = (
  entry: TurnJudgmentEntry,
  call: Parameters<OwnerRuleTurnAsk>[0],
) => Promise<OwnerRuleTurnResidentAnswer>;

/** The work records the turn's agent wrote in it (ADR-0877). */
async function writtenIn(
  storage: InstructionCaptureContext["storage"],
  entry: TurnJudgmentEntry,
  reading: KnowledgeDeliveryReading,
  range: { path: string; start: number },
  transcript: TurnTranscript,
): Promise<TurnWrittenRecord[]> {
  const { agentId } = entry;
  const conversationId = entry.session?.conversationId ?? null;
  if (agentId === null || conversationId === null) return [];
  return turnWrittenRecords({
    reading,
    path: range.path,
    from: range.start,
    end: transcript.end,
    lines: transcript.lines,
    starts: transcript.starts,
    read: (span) =>
      agentWrittenRecords(storage, { kind: "agent", agentId, workspaceId: conversationId }, span),
  });
}

/** The resident's call: governed by the delegation, the host admission, and the budget. */
function governedAsk(context: InstructionCaptureContext): OwnerRuleTurnResidentAsk {
  return async (entry, { stage, tier, systemPrompt, request }) => {
    const key = sha256(canonicalJson([entry.turnKey, stage, canonicalJson(request)]));
    const call = await runGovernedCaptureCall({
      context,
      call: {
        captureId: `kcap_${key.slice(7, 31)}`,
        runPrefix: stage === "judge" ? "turnjudge" : "turncheck",
        turnEventPrefix: "ktjg",
        stage: OWNER_RULE_TURN_JUDGMENT_STAGE,
        purpose: "owner_rule_turn_rejudge",
        ...(tier === undefined ? {} : { tier }),
      },
      systemPrompt,
      catalogEntries: [],
      sourceRevision: entry.turnDigest,
      request: async () => request,
    });
    if (call.status === "assessed") return { status: "answered", value: call.value };
    return call.status === "deferred"
      ? { status: "deferred", hold: call.reason }
      : { status: "failed" };
  };
}

/**
 * The records a promise of `target`'s turn is judged against (`skip` when it is judged for none),
 * and what a send-back of it keeps of them; null when they cannot be read.
 */
function promisedWork(
  context: InstructionCaptureContext,
  target: ResidentTarget,
  given?: (agentId: string, endedAt: string) => OwnerRuleTurnEvidence["openWork"] | null,
): { openWork: OwnerRuleTurnEvidence["openWork"] | "skip"; work: PromiseWork | null } | null {
  const { agentId, session } = target.entry;
  let through: number | null = null;
  const stored = (agent: string, endedAt: string) => {
    const conversationId = session?.conversationId ?? null;
    const read = agentOpenWorkRecords(context.storage, agent, endedAt, conversationId);
    through = read?.through ?? null;
    return read?.openWork ?? null;
  };
  try {
    const openWork = promiseWork(target.entry, given ?? stored, target);
    const work =
      agentId === null || through === null ? null : { agentId, endedAt: target.endedAt, through };
    return { openWork, work };
  } catch {
    return null;
  }
}

export async function runOwnerRuleTurnRejudgeCycle(
  context: InstructionCaptureContext,
  /**
   * Test seams: the provider call, the rules and the agent's own instructions (ADR-0852, section
   * 3) a turn is judged against, and an agent's open work records (null where the repository keeps
   * none). `skip`: turns this drain already found
   * unreadable, left for a later cycle.
   */
  options: {
    skip?: ReadonlySet<string>;
    ask?: OwnerRuleTurnResidentAsk;
    rules?: typeof recordedRules;
    instructions?: typeof recordedInstructions;
    openWork?: (agentId: string, endedAt: string) => OwnerRuleTurnEvidence["openWork"] | null;
  } = {},
): Promise<OwnerRuleTurnRejudgeResult> {
  const root = context.storage.paths.repositoryRoot;
  const now = context.now();
  const record = await readTurnJudgmentRecord(root, now);
  if (record.status === "unreadable") return { status: "judgments_unreadable" };
  const target = residentTarget(record.entries, options.skip);
  if (target === null) return { status: "idle" };
  const { entry, range } = target;
  const reading = turnReadings.get(entry.provider)!;
  const read = await readTurnTranscriptOutcome(reading, range.path, range.start, range.end);
  const given = await Promise.all([
    (options.rules ?? recordedRules)(root, entry, target.also),
    (options.instructions ?? recordedInstructions)(root, entry, target.also),
  ]).then(
    (read) => read.flat(),
    () => null,
  );
  const promised = promisedWork(context, target, options.openWork);
  if (given === null || promised === null) return { status: "unavailable" };
  const { openWork, work } = promised;
  if (read.status !== "read") return settleUnreadable(context, root, target, read);
  const { transcript } = read;
  // ADR-0877: a turn is never judged as if it wrote no records because they could not be read.
  const records = await writtenIn(context.storage, entry, reading, range, transcript).catch(
    () => null,
  );
  if (records === null) return { status: "unavailable" };
  const rules = openWork === "skip" ? given : [...given, TURN_PROMISE_REQUIREMENT];
  const residentAsk = options.ask ?? governedAsk(context);
  let deferred = false;
  let hold: OwnerRuleTurnHold | undefined;
  let judged = false;
  const ask: OwnerRuleTurnAsk = async (call) => {
    if (deferred) return { status: "failed", reason: "call_failed" };
    const answer = await residentAsk(entry, call);
    if (answer.status === "answered") {
      if (call.stage === "judge") judged = true;
      return answer;
    }
    if (answer.status === "deferred") {
      deferred = true;
      hold = answer.hold;
    }
    return { status: "failed", reason: "call_failed" };
  };
  // One call at a time: the host admits one call per repository, so parallel checks would be
  // held back and the turn never finished. Its calls are outside the cycle's provider quantum.
  const judgment = await judgeOwnerRuleTurn({
    rules,
    evidence: turnJudgmentEvidence({
      reading,
      transcript,
      lastMessage: null,
      executionRoot: root,
      openWork: openWork === "skip" ? [] : openWork,
      records,
    }),
    ask,
    checks: "sequential",
  });
  const finished = context.now();
  // The entry is written only as the cycle read it: a `Stop` may have judged the turn, or added a
  // hold's `heldBy` or a second `Stop`'s `afterHold` to it, while the calls ran. Then the result
  // is dropped and a later cycle reads the entry again, so nothing another writer recorded is lost.
  const write = (written: TurnJudgmentEntry) =>
    writeTurnJudgments(root, [written], { now: finished, waitMs: 2_000, readAs: [entry] });
  // A call the host held back, because the host was full or the provider paused, is no attempt:
  // the turn waits as it was for a later cycle. A judgment that ran and did not finish spends one.
  const judgeCalls = target.judgeCalls + (judged ? 1 : 0);
  const held = hold === undefined ? {} : { hold };
  if (target.kind === "correction") {
    const result = { judgment, end: transcript.end, basis: "turn" as const };
    const { written: corrected, ...written } = await writeJudgedCorrection(root, {
      holder: entry,
      named: target.named,
      result,
      deferred,
      attempts: target.attempts,
      judgeCalls,
      finished,
    });
    // ADR-0854: what the turn wrote after its hold is never held again, so what this judgment
    // confirms first goes back at the session's next tool call.
    if (corrected !== null)
      await sendBackRejudged(root, corrected, "after_hold", entry, {
        rules,
        judgment,
        work,
        finished,
      });
    return written.status === "deferred" && deferred ? { ...written, ...held } : written;
  }
  if (deferred) {
    // The judgment ran and its checks were held back: count the call, so it is not repeated
    // without bound.
    if (judged)
      await write({ ...entry, updatedAt: finished.toISOString(), residentJudgeCalls: judgeCalls });
    return { status: "deferred", turnKey: entry.turnKey, ...held };
  }
  const settled = judgedTurnEntry(
    entry,
    rules,
    { judgment, end: transcript.end, basis: "turn" },
    { provider: context.provider, model: null },
    finished,
  );
  const attempted =
    settled.status === "judged"
      ? settled
      : {
          ...settled,
          residentAttempts: target.attempts + 1,
          residentJudgeCalls: judgeCalls,
        };
  const written = await write(attempted);
  // ADR-0854: a turn its `Stop` left unchecked was held for nothing it did not confirm, so what
  // this judgment confirms first goes back at the session's next tool call.
  if (written.length === 1)
    await sendBackRejudged(root, attempted, "turn", entry, { rules, judgment, work, finished });
  return written.length === 1 && settled.status === "judged"
    ? { status: "judged", turnKey: entry.turnKey }
    : { status: "deferred", turnKey: entry.turnKey };
}

/** The violations of rules `before` did not confirm: what a judgment adds to a recorded entry. */
const newlyConfirmed = (
  after: readonly TurnJudgmentViolation[],
  before: readonly TurnJudgmentViolation[] | undefined,
) => after.filter((violation) => !(before ?? []).some((held) => held.ruleId === violation.ruleId));

/**
 * ADR-0854: sends back what the resident's judgment of `part` confirmed first on `written`, the
 * entry it wrote over `read`. Never throws: a send-back that cannot be written leaves the
 * violation on the entry, where the violations report finds it unsent.
 */
function sendBackRejudged(
  root: string,
  written: TurnJudgmentEntry,
  part: RuleSendBackTurnPart,
  read: TurnJudgmentEntry,
  judged: {
    rules: readonly OwnerRuleTurnSubject[];
    judgment: OwnerRuleTurnJudgment;
    work: PromiseWork | null;
    finished: Date;
  },
) {
  const turn = part === "turn";
  return sendBackTurnJudgment(
    root,
    written,
    judgedTurnWords({
      entry: written,
      part,
      stretch: turn ? written.transcript : (written.afterHold?.transcript ?? null),
      rules: judged.rules,
      judgment: judged.judgment,
      work: judged.work,
      send: turn
        ? newlyConfirmed(written.violations, read.violations)
        : newlyConfirmed(written.afterHold?.violations ?? [], read.afterHold?.violations),
      now: judged.finished,
    }),
  );
}

/**
 * ADR-0852, section 1: a target whose transcript stretch cannot be read is that target's outcome,
 * never the cycle's. It stays unchecked and spends one attempt, so the existing backoff stops
 * trying it and the drain reaches the turns after it. The reason keeps the two failures apart: a
 * file that names nothing is `transcript_unreadable`, a read that failed is
 * `transcript_read_failed`, and the drain leaves either for a later cycle, so a failure that
 * passes is read again. No call is made, so neither the judge nor the judgment calls change.
 */
async function settleUnreadable(
  context: InstructionCaptureContext,
  root: string,
  target: ResidentTarget,
  read: Exclude<TurnTranscriptRead, { status: "read" }>,
): Promise<OwnerRuleTurnRejudgeResult> {
  const { entry } = target;
  const finished = context.now();
  const failed = read.status === "failed";
  const reason = failed ? "transcript_read_failed" : "transcript_unreadable";
  if (target.kind === "correction")
    await writeJudgedCorrection(root, {
      holder: entry,
      named: target.named,
      result: { judgment: { status: "unchecked", reason }, end: null, basis: "turn" },
      deferred: false,
      attempts: target.attempts,
      judgeCalls: target.judgeCalls,
      finished,
    });
  else
    await writeTurnJudgments(
      root,
      [
        {
          ...entry,
          updatedAt: finished.toISOString(),
          reason,
          residentAttempts: target.attempts + 1,
        },
      ],
      { now: finished, waitMs: 2_000, readAs: [entry] },
    );
  return { status: "unreadable", turnKey: entry.turnKey, failed, code: failed ? read.code : null };
}
