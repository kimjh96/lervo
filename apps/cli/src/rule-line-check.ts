// ADR-0854 (the build of ADR-0852 §4): a tool call's line check. It claims the session's words
// written since its last check, with the work records written meanwhile (ADR-0877), judges them
// against every owner rule about the turn's words, and records what it confirmed broken in the
// session's send-back record, from which a later tool call is denied once with the rule and words.
// Work it gave another agent meanwhile is judged against the owner's words beside it (ADR-0883).
// The hook never waits for it: its reads run in the hook's slot, its judgment is parked, so the
// call runs while the check is made.
import { lstat } from "node:fs/promises";

import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import { sha256 } from "@lervo/repository-knowledge";
import {
  claimLineCheck,
  finishLineCheck,
  judgedWords,
  judgeOwnerRuleTurn,
  ownerWordsTo,
  recordedJudgmentAsk,
  SEND_BACK_LOCK_WAIT_MS,
  turnJudgmentEvidence,
  type LineCheckClaim,
  type OwnerRuleTurnJudgment,
  type TurnWrittenRecord,
} from "@lervo/repository-knowledge-runtime";

import { claimAssignmentScopes, type AssignmentScopePorts } from "./assignment-scope-check.js";
import { lineWordsSince, type LineWords } from "./rule-line-words.js";
import { lookUpSessionAgent, type SessionAgentLookup } from "./session-agent.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import { parkedTurnJudgment } from "./turn-judgment-parking.js";
import { turnWordsRules, type TurnJudgmentRule } from "./turn-judgment-rules.js";
import { sessionWrittenRecords } from "./turn-written-records.js";

/** How long one check's judgment may take; past it its words are counted unchecked. */
export const LINE_CHECK_JUDGMENT_MS = 60_000;
/** How long a call waits to claim its stretch; past it the next call claims it. */
const CLAIM_LOCK_WAIT_MS = 200;

export interface RuleLineCheckInput {
  evidenceRoot: string;
  executionRoot: string;
  provider: "claude" | "codex";
  providerSessionId: string;
  transcriptPath: string;
  reading: KnowledgeDeliveryReading;
}

export interface RuleLineCheckPorts {
  openAsk: OpenTurnJudgmentAsk;
  /** The owner rules about the turn's words; null when they cannot be read. */
  rules(input: {
    evidenceRoot: string;
    executionRoot: string;
    now: Date;
  }): Promise<TurnJudgmentRule[] | null>;
  /** The session's agent, whose work records are judged with its words. */
  agent(provider: "claude" | "codex", providerSessionId: string): Promise<SessionAgentLookup>;
  /** The records the agent wrote in a stretch (ADR-0877); a store that cannot be read rejects. */
  writtenRecords: typeof sessionWrittenRecords;
  /** The owner's words the agent had received, for the work it gave out (ADR-0883). */
  ownerWords: AssignmentScopePorts["ownerWords"];
  now(): Date;
  /** The `performance.now()` clock the judgment's deadline is on. */
  clock(): number;
}

/** What one check did. */
export type RuleLineCheckResult =
  /** The transcript is not a regular file, or the session has no new words, or a check runs. */
  | "not_claimed"
  /** The claimed stretch could not be read; the next call claims it again. */
  | "released"
  /** The stretch was read and recorded, judged or counted unchecked. */
  | "finished"
  /** Another call took the stretch over first; its finding stands. */
  | "superseded";

/**
 * The work records the session's agent wrote in the stretch, with the agent; no record and no agent
 * for a session that is no agent's; null when that could not be read.
 */
async function writtenIn(
  input: RuleLineCheckInput,
  ports: RuleLineCheckPorts,
  words: LineWords,
): Promise<{ agentId: string | null; records: TurnWrittenRecord[] } | null> {
  try {
    const found = await ports.agent(input.provider, input.providerSessionId);
    if (found.status === "unreadable") return null;
    if (found.status === "none" || found.agent.conversationId === null)
      return { agentId: null, records: [] };
    const records = await ports.writtenRecords({
      root: input.executionRoot,
      agent: { agentId: found.agent.agentId, conversationId: found.agent.conversationId },
      reading: input.reading,
      path: input.transcriptPath,
      from: words.start,
      lines: words.lines,
      starts: words.starts,
    });
    return { agentId: found.agent.agentId, records };
  } catch {
    return null;
  }
}

interface LineJudgment {
  unchecked: number;
  judgment: OwnerRuleTurnJudgment | null;
  rules: TurnJudgmentRule[];
}

/**
 * Judges the stretch against the rules and, beside it, the work it gave out against the owner's
 * words (ADR-0883). Everything either reads of the session is read before the first provider call
 * opens, as the check is parked from there. `scopes` ends with the second and never rejects.
 */
async function judged(
  input: RuleLineCheckInput,
  ports: RuleLineCheckPorts,
  words: LineWords,
): Promise<LineJudgment & { scopes: Promise<void> }> {
  const written = await writtenIn(input, ports, words);
  const judgeScopes =
    written === null || written.agentId === null
      ? null
      : await claimAssignmentScopes(
          {
            evidenceRoot: input.evidenceRoot,
            session: { provider: input.provider, providerSessionId: input.providerSessionId },
            agentId: written.agentId,
            records: written.records,
          },
          ports,
        );
  const judgeRules = await lineRules(input, ports, words, written?.records ?? null);
  const scopes = judgeScopes?.(ports.clock() + LINE_CHECK_JUDGMENT_MS) ?? Promise.resolve();
  return { ...(await judgeRules()), scopes };
}

/** Reads the rules the stretch is judged by; the judgment it returns reads nothing more. */
async function lineRules(
  input: RuleLineCheckInput,
  ports: RuleLineCheckPorts,
  words: LineWords,
  records: readonly TurnWrittenRecord[] | null,
): Promise<() => Promise<LineJudgment>> {
  const read = words.end - words.start;
  const messages = input.reading.turnMessages?.call(input.reading, words.lines) ?? [];
  const spoke = messages.some((entry) => entry.kind === "text" && entry.text.trim() !== "");
  // A stretch with no message and no record of the agent breaks no rule about its words: no call
  // is made. One whose records could not be read is not known to be such a stretch.
  if (!spoke && (records === null || records.length === 0))
    return async () => ({
      unchecked: words.skipped + (records === null ? read : 0),
      judgment: null,
      rules: [],
    });
  const rules = await ports.rules({ ...input, now: ports.now() });
  if (rules === null)
    return async () => ({ unchecked: words.skipped + read, judgment: null, rules: [] });
  if (rules.length === 0) return async () => ({ unchecked: words.skipped, judgment: null, rules });
  return () => judgedByRules(input, ports, words, records, rules);
}

/** The words the stretch holds and how the judgment went, as the cursor records it. */
async function judgedByRules(
  input: RuleLineCheckInput,
  ports: RuleLineCheckPorts,
  words: LineWords,
  records: readonly TurnWrittenRecord[] | null,
  rules: TurnJudgmentRule[],
): Promise<LineJudgment> {
  const evidence = {
    ...turnJudgmentEvidence({
      reading: input.reading,
      transcript: {
        lines: words.lines,
        starts: words.starts,
        end: words.end,
        earlierNotRead: words.skipped > 0,
      },
      lastMessage: null,
      executionRoot: input.executionRoot,
      openWork: [],
      records: records ?? [],
    }),
    turnRunning: true as const,
  };
  const bound = await ports.openAsk(input.provider, ports.clock() + LINE_CHECK_JUDGMENT_MS);
  const ask = recordedJudgmentAsk({
    root: input.evidenceRoot,
    ask: bound.ask,
    call: {
      source: "line_check",
      ...bound.judge,
      sessionDigest: sha256(input.providerSessionId),
      turnKey: null,
      wordsEnd: words.end,
    },
    now: ports.now,
  });
  const judgment = await judgeOwnerRuleTurn({ rules, evidence, ask });
  // Records that could not be read leave the stretch unchecked; what its words broke still counts.
  return {
    unchecked:
      words.skipped +
      (judgment.status === "judged" && records !== null ? 0 : words.end - words.start),
    judgment,
    rules,
  };
}

async function finishClaim(
  input: RuleLineCheckInput,
  ports: RuleLineCheckPorts,
  claim: LineCheckClaim,
): Promise<RuleLineCheckResult> {
  const session = { provider: input.provider, providerSessionId: input.providerSessionId };
  let words: LineWords;
  try {
    words = await lineWordsSince(input.transcriptPath, claim.start, claim.end, input.reading);
  } catch {
    // Nothing was read: the claim is released where it started, for the next call to claim.
    await finishLineCheck(
      input.evidenceRoot,
      session,
      claim,
      { end: claim.start, unchecked: 0, judged: null },
      { waitMs: SEND_BACK_LOCK_WAIT_MS, now: ports.now() },
    );
    return "released";
  }
  const found = await judged(input, ports, words);
  const finding = {
    end: words.end,
    unchecked: found.unchecked,
    judged:
      found.judgment === null
        ? null
        : judgedWords({
            source: "line_check",
            stretch: { path: input.transcriptPath, start: words.start, end: words.end },
            rules: found.rules,
            judgment: found.judgment,
            // Nothing holds a tool call's words, so every break the check confirms goes back.
            send: found.judgment.status === "judged" ? found.judgment.violations : [],
            words: true,
            now: ports.now(),
          }),
  };
  try {
    const finished = await finishLineCheck(input.evidenceRoot, session, claim, finding, {
      waitMs: SEND_BACK_LOCK_WAIT_MS,
      now: ports.now(),
    });
    return finished ? "finished" : "superseded";
  } finally {
    // The rules' finding never waits for it; the check is not over, and stays parked, until it is.
    await found.scopes;
  }
}

/**
 * Checks the session's new words: claims them, judges them, and records the finding. Throws when
 * the send-back record cannot be read or stays locked; the stretch then stays for a later call.
 */
export async function checkRuleLine(
  input: RuleLineCheckInput,
  ports: RuleLineCheckPorts,
): Promise<RuleLineCheckResult> {
  const stats = await lstat(input.transcriptPath).catch(() => null);
  if (!stats?.isFile()) return "not_claimed";
  const claim = await claimLineCheck(
    input.evidenceRoot,
    { provider: input.provider, providerSessionId: input.providerSessionId },
    { path: input.transcriptPath, size: stats.size, now: ports.now() },
    { waitMs: CLAIM_LOCK_WAIT_MS },
  );
  return claim === null ? "not_claimed" : finishClaim(input, ports, claim);
}

/** What a check reads of its checkout's store and of the session's agent. */
type StorePort = "rules" | "agent" | "writtenRecords" | "ownerWords";
const storePorts: Pick<RuleLineCheckPorts, StorePort> = {
  rules: turnWordsRules,
  agent: (provider, providerSessionId) => lookUpSessionAgent(provider, providerSessionId),
  writtenRecords: sessionWrittenRecords,
  ownerWords: ownerWordsTo,
};

/**
 * Starts the line check of a call already answered, in the checkout `roots` names, without
 * waiting for it. Its reads drain with the hook's slot; from its first provider call it is parked
 * as `line_check`. Never rejects.
 */
export function startRuleLineCheck(
  roots: Promise<{ evidenceRoot: string; executionRoot: string }>,
  call: Omit<RuleLineCheckInput, "evidenceRoot" | "executionRoot">,
  ports: Omit<RuleLineCheckPorts, StorePort> & Partial<Pick<RuleLineCheckPorts, StorePort>>,
): Promise<RuleLineCheckResult | "failed"> {
  return parkedTurnJudgment(
    ports.openAsk,
    async (openAsk) => {
      try {
        const { evidenceRoot, executionRoot } = await roots;
        return await checkRuleLine(
          { ...call, evidenceRoot, executionRoot },
          { ...storePorts, ...ports, openAsk },
        );
      } catch {
        return "failed" as const;
      }
    },
    "line_check",
  );
}
