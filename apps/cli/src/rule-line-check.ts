// ADR-0854 (the build of ADR-0852 §4): a tool call's line check. It reads the session's words
// written since its last check, with the work records written meanwhile (ADR-0877), leaves a short
// stretch with nothing to judge where it is, and otherwise claims the stretch, judges it
// against every owner rule about the turn's words and the agent's own instructions, and records what it confirmed broken in the
// session's send-back record, from which a later tool call is denied once with the rule and words. The hook never waits for it: its reads run in the
// hook's slot, its judgment is parked, so the call runs while the check is made.
import { lstat } from "node:fs/promises";

import type { KnowledgeDeliveryReading, KnowledgeTurnEntry } from "@lervo/adapter-contract";
import { sha256 } from "@lervo/repository-knowledge";
import {
  agentInstructionSubjects,
  claimedLineStretch,
  claimLineCheck,
  finishLineCheck,
  judgedWords,
  judgeOwnerRuleTurn,
  readSendBackRecord,
  recordedJudgmentAsk,
  SEND_BACK_LOCK_WAIT_MS,
  turnJudgmentEvidence,
  type LineCheckClaim,
  type OwnerRuleTurnJudgment,
  type SendBackSession,
  type TurnWrittenRecord,
} from "@lervo/repository-knowledge-runtime";

import { LINE_CHECK_BYTES, lineWordsSince, type LineWords } from "./rule-line-words.js";
import { lookUpSessionAgent, type SessionAgentLookup } from "./session-agent.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import { parkedTurnJudgment } from "./turn-judgment-parking.js";
import type { AgentInstructionsPort } from "./turn-judgment-instructions.js";
import { turnWordsRules, type TurnJudgmentRule } from "./turn-judgment-rules.js";
import { transcriptOwnStart } from "./transcript-own-start.js";
import { sessionWrittenRecords } from "./turn-written-records.js";

/** How long one check's judgment may take; past it its words are counted unchecked. */
export const LINE_CHECK_JUDGMENT_MS = 60_000;
/** How long a call waits to claim its stretch; past it the next call claims it. */
const CLAIM_LOCK_WAIT_MS = 200;
/**
 * The longest stretch with nothing to judge that is left unrecorded: the next call reads it again
 * from the record's place. Past it the place is moved, so that a call never reads much more than
 * what is new and one read still holds the words that follow.
 */
export const QUIET_STRETCH_BYTES = LINE_CHECK_BYTES / 4;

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
  /** The agent's own instructions in force, judged beside the rules (ADR-0852, section 3). */
  instructions: AgentInstructionsPort;
  /** The owner rules about the turn's words; null when they cannot be read. */
  rules(input: {
    evidenceRoot: string;
    executionRoot: string;
    now: Date;
  }): Promise<TurnJudgmentRule[] | null>;
  /** The session's agent, whose work records and instructions are judged with its words. */
  agent(provider: "claude" | "codex", providerSessionId: string): Promise<SessionAgentLookup>;
  /** The records the agent wrote in a stretch (ADR-0877); a store that cannot be read rejects. */
  writtenRecords: typeof sessionWrittenRecords;
  now(): Date;
  /** The `performance.now()` clock the judgment's deadline is on. */
  clock(): number;
}

/** What one check did. */
export type RuleLineCheckResult =
  /** The transcript is not a regular file, or the session has no new words, or a check runs. */
  | "not_claimed"
  /** Nothing in the new words is judged; the record stays, and the next call reads them again. */
  | "quiet"
  /** The claimed stretch could not be read; the next call claims it again. */
  | "released"
  /** The stretch was read and recorded, judged or counted unchecked. */
  | "finished"
  /** Another call took the stretch over first; its finding stands. */
  | "superseded";

/**
 * The work records the session's agent wrote in the stretch, none for a session that is no agent's;
 * null when that could not be read.
 */
async function writtenIn(
  input: RuleLineCheckInput,
  ports: RuleLineCheckPorts,
  words: LineWords,
  found: SessionAgentLookup,
): Promise<TurnWrittenRecord[] | null> {
  try {
    if (found.status === "unreadable") return null;
    if (found.status === "none" || found.agent.conversationId === null) return [];
    return await ports.writtenRecords({
      root: input.evidenceRoot,
      agent: { agentId: found.agent.agentId, conversationId: found.agent.conversationId },
      reading: input.reading,
      path: input.transcriptPath,
      from: words.start,
      end: words.end,
      lines: words.lines,
      starts: words.starts,
    });
  } catch {
    return null;
  }
}

/** What a stretch holds for a judgment. */
interface ReadStretch {
  words: LineWords;
  messages: readonly KnowledgeTurnEntry[];
  /** Whether it holds a message in the agent's own words. */
  spoke: boolean;
  agent: SessionAgentLookup;
  /** The records the agent wrote in it; null when they could not be read. */
  records: TurnWrittenRecord[] | null;
}

/** Reads the transcript from `start` to `end`. Throws when the transcript cannot be read. */
async function readStretch(
  input: RuleLineCheckInput,
  ports: RuleLineCheckPorts,
  start: number,
  end: number,
): Promise<ReadStretch> {
  const words = await lineWordsSince(input.transcriptPath, start, end, input.reading);
  const messages = input.reading.turnMessages?.call(input.reading, words.lines) ?? [];
  const spoke = messages.some(
    (entry) => entry.kind === "text" && entry.retold !== true && entry.text.trim() !== "",
  );
  const agent = await ports
    .agent(input.provider, input.providerSessionId)
    .catch(() => ({ status: "unreadable" as const }));
  return { words, messages, spoke, agent, records: await writtenIn(input, ports, words, agent) };
}

/**
 * Whether a stretch read from `start` was read whole, holds nothing to judge or count, and is
 * short. A message the provider retold is counted, so a stretch with one is claimed: a prompt that
 * came before the next check would leave it out of the count.
 */
const isQuiet = ({ words, messages, records }: ReadStretch, start: number): boolean =>
  !messages.some((entry) => entry.kind === "text") &&
  records?.length === 0 &&
  words.skipped === 0 &&
  words.end - start <= QUIET_STRETCH_BYTES;

/** How the judgment of a stretch went, as the cursor records it. */
async function judged(
  input: RuleLineCheckInput,
  ports: RuleLineCheckPorts,
  { words, spoke, agent, records }: ReadStretch,
): Promise<{
  unchecked: number;
  judgment: OwnerRuleTurnJudgment | null;
  rules: TurnJudgmentRule[];
}> {
  const read = words.end - words.start;
  // A stretch with no message in the agent's own words and no record of the agent breaks no rule about its words: no call
  // is made. One whose records could not be read is not known to be such a stretch.
  if (!spoke && (records === null || records.length === 0))
    return {
      unchecked: words.skipped + (records === null ? read : 0),
      judgment: null,
      rules: [],
    };
  // An agent that could not be read left the records unread too, so the stretch counts unchecked;
  // what its words broke of the owner rules still counts.
  const agentId = agent.status === "agent" ? agent.agent.agentId : null;
  const [owner, own] = await Promise.all([
    ports.rules({ ...input, now: ports.now() }),
    ports.instructions(input.executionRoot, agentId).catch(() => null),
  ]);
  if (owner === null || own === null)
    return { unchecked: words.skipped + read, judgment: null, rules: [] };
  const rules = [...owner, ...own];
  if (rules.length === 0) return { unchecked: words.skipped, judgment: null, rules };
  const evidence = {
    ...turnJudgmentEvidence({
      reading: input.reading,
      transcript: {
        lines: words.lines,
        starts: words.starts,
        // `words.start` is the stretch's, whose first words may be skipped; nothing before the first
        // line read was judged, so no send-back delivered before it is settled by this stretch.
        from: words.starts[0] ?? words.end,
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
    strongModel: bound.strongModel,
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
    unchecked: words.skipped + (judgment.status === "judged" && records !== null ? 0 : read),
    judgment,
    rules,
  };
}

async function finishClaim(
  input: RuleLineCheckInput,
  ports: RuleLineCheckPorts,
  session: SendBackSession,
  claim: LineCheckClaim,
  /** The claimed stretch when it was read before the claim. */
  readBefore: ReadStretch | null,
): Promise<RuleLineCheckResult> {
  let stretch: ReadStretch;
  try {
    stretch = readBefore ?? (await readStretch(input, ports, claim.start, claim.end));
  } catch {
    // Nothing was read: the claim is released where it started, for the next call to claim.
    await finishLineCheck(
      input.evidenceRoot,
      session,
      claim,
      { end: claim.start, unchecked: 0, retold: null, judged: null },
      { waitMs: SEND_BACK_LOCK_WAIT_MS, now: ports.now() },
    );
    return "released";
  }
  const { words, messages } = stretch;
  const found = await judged(input, ports, stretch);
  const finding = {
    end: words.end,
    unchecked: found.unchecked,
    // Counted whatever the judgment did: it was never shown these (delivery.md, "What is judged").
    retold: messages.filter((entry) => entry.kind === "text" && entry.retold === true).length,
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
  const finished = await finishLineCheck(input.evidenceRoot, session, claim, finding, {
    waitMs: SEND_BACK_LOCK_WAIT_MS,
    now: ports.now(),
  });
  return finished ? "finished" : "superseded";
}

/**
 * Checks the session's new words: reads them, and unless they are quiet claims them, judges them,
 * and records the finding. A quiet stretch takes no lock and writes nothing: most tool calls follow
 * no words, and a write for each only told how far a check read. Throws when the send-back record
 * cannot be read or stays locked; the stretch then stays for a later call.
 */
export async function checkRuleLine(
  input: RuleLineCheckInput,
  ports: RuleLineCheckPorts,
): Promise<RuleLineCheckResult> {
  const stats = await lstat(input.transcriptPath).catch(() => null);
  if (!stats?.isFile()) return "not_claimed";
  const session = { provider: input.provider, providerSessionId: input.providerSessionId };
  const record = await readSendBackRecord(input.evidenceRoot, session);
  const call = {
    path: input.transcriptPath,
    size: stats.size,
    // Read only for a transcript no check has read; one that cannot say is read from its first line.
    ownStart:
      record?.transcriptPath === input.transcriptPath && (record.checkedTo ?? 0) > 0
        ? 0
        : ((await transcriptOwnStart(input.provider, input.transcriptPath)) ?? 0),
    now: ports.now(),
  };
  const next = claimedLineStretch(record, {
    ...call,
    provider: input.provider,
  });
  if (next === null) return "not_claimed";
  const { start, end } = next.claim;
  // A stretch that cannot be read is claimed and released below, as one that fails after its claim.
  const read = await readStretch(input, ports, start, end).catch(() => null);
  // A place that starts over, as for a transcript that became shorter, is recorded at once: left as
  // it was, a transcript that grew past the old place would be read on from there.
  const continues =
    record === null ||
    (record.transcriptPath === input.transcriptPath && record.checkedTo === start);
  if (read !== null && continues && isQuiet(read, start)) return "quiet";
  const claim = await claimLineCheck(input.evidenceRoot, session, call, {
    waitMs: CLAIM_LOCK_WAIT_MS,
  });
  if (claim === null) return "not_claimed";
  // Another call may have moved the place since the read; the claim then names another stretch.
  return finishClaim(input, ports, session, claim, claim.start === start ? read : null);
}

/** What a check reads of its checkout's store and of the session's agent. */
type StorePort = "rules" | "instructions" | "agent" | "writtenRecords";
const storePorts: Pick<RuleLineCheckPorts, StorePort> = {
  rules: turnWordsRules,
  instructions: agentInstructionSubjects,
  agent: (provider, providerSessionId) => lookUpSessionAgent(provider, providerSessionId),
  writtenRecords: sessionWrittenRecords,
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
