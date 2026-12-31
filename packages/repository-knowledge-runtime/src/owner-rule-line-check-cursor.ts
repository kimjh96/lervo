// ADR-0854: how far the line check read one session's words, and the check in flight. A tool call
// claims the stretch from where the last check stopped to the transcript's size, judges it while
// the call runs, and finishes it: the cursor moves to the end of the whole lines read and what the
// judgment found goes to the send-back record. At most one check per session is in flight; a claim
// older than `LINE_CHECK_CLAIM_MS` is taken over, since its check stopped without finishing.
import {
  emptySendBackRecord,
  withJudgedWords,
  type JudgedWords,
  type RuleSendBackRecord,
} from "./owner-rule-send-back-record.js";
import { updateSendBackRecord, type SendBackSession } from "./owner-rule-send-back-store.js";

/** How long a claimed check may run before another call takes its stretch over. */
export const LINE_CHECK_CLAIM_MS = 120_000;

/** One claimed stretch of one transcript. */
export interface LineCheckClaim {
  path: string;
  start: number;
  end: number;
  since: string;
}

/** What a check found in its claimed stretch. */
export interface LineCheckFinding {
  /** Where the whole lines it read end; the next check starts there. */
  end: number;
  /** Bytes of the running turn's words in the stretch that no judgment read. */
  unchecked: number;
  /**
   * Messages of the agent in it that the provider retold, which no judgment is shown; null when
   * the stretch was not read, which leaves the record's count as it was.
   */
  retold: number | null;
  /** The judgment of the words it read; null when it read no words of the agent or none finished. */
  judged: JudgedWords | null;
}

/**
 * The record with the stretch claimed, and the claim; null when there is nothing new to read or a
 * younger claim is in flight. A transcript that is not the one read before, or shorter than where
 * the last check stopped, is read from `ownStart`, where the session's own lines start in it.
 */
export function claimedLineStretch(
  record: RuleSendBackRecord | null,
  call: {
    provider: SendBackSession["provider"];
    path: string;
    size: number;
    ownStart: number;
    now: Date;
  },
): { record: RuleSendBackRecord; claim: LineCheckClaim } | null {
  const base = record ?? emptySendBackRecord(call.provider, call.now);
  const continued = base.transcriptPath === call.path && base.checkedTo <= call.size;
  const start = continued ? base.checkedTo : Math.min(call.ownStart, call.size);
  if (start === call.size) return null;
  if (
    continued &&
    base.checking !== undefined &&
    call.now.getTime() - Date.parse(base.checking.since) < LINE_CHECK_CLAIM_MS
  )
    return null;
  const since = call.now.toISOString();
  const claim = { path: call.path, start, end: call.size, since };
  return {
    record: {
      ...base,
      transcriptPath: call.path,
      checkedTo: start,
      checking: { start, end: call.size, since },
      updatedAt: since,
    },
    claim,
  };
}

const holds = (record: RuleSendBackRecord, claim: LineCheckClaim) =>
  record.transcriptPath === claim.path &&
  record.checking?.start === claim.start &&
  record.checking.end === claim.end &&
  record.checking.since === claim.since;

/**
 * The record after the claimed check finished; null when the claim no longer holds, since another
 * check took the stretch over and its finding stands.
 */
export function finishedLineStretch(
  record: RuleSendBackRecord | null,
  claim: LineCheckClaim,
  finding: LineCheckFinding,
  now: Date,
): RuleSendBackRecord | null {
  if (record === null || !holds(record, claim)) return null;
  const { checking: _finished, ...rest } = record;
  const moved: RuleSendBackRecord = {
    ...rest,
    checkedTo: finding.end,
    unchecked:
      finding.unchecked > 0
        ? {
            stretches: record.unchecked.stretches + 1,
            bytes: record.unchecked.bytes + finding.unchecked,
          }
        : record.unchecked,
    ...(finding.retold === null
      ? {}
      : {
          retold: {
            messages: (record.retold?.messages ?? 0) + finding.retold,
            earlierNotCounted: record.retold?.earlierNotCounted ?? true,
          },
        }),
    updatedAt: now.toISOString(),
  };
  return finding.judged === null ? moved : withJudgedWords(moved, finding.judged);
}

/** Claims the session's next stretch under the lock; null when there is none to claim. Throws. */
export function claimLineCheck(
  root: string,
  session: SendBackSession,
  call: { path: string; size: number; ownStart: number; now: Date },
  options: { waitMs: number },
): Promise<LineCheckClaim | null> {
  return updateSendBackRecord(
    root,
    session,
    (current) => {
      const claimed = claimedLineStretch(current, { ...call, provider: session.provider });
      return claimed === null
        ? { record: null, result: null }
        : { record: claimed.record, result: claimed.claim };
    },
    options,
  );
}

/** Finishes a claimed check under the lock; false when its claim no longer held. Throws. */
export function finishLineCheck(
  root: string,
  session: SendBackSession,
  claim: LineCheckClaim,
  finding: LineCheckFinding,
  options: { waitMs: number; now: Date },
): Promise<boolean> {
  return updateSendBackRecord(
    root,
    session,
    (current) => {
      const record = finishedLineStretch(current, claim, finding, options.now);
      return { record, result: record !== null };
    },
    options,
  );
}
