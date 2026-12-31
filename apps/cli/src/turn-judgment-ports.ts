// What a turn judgment at `Stop` reads and writes, as ports so the orchestration is tested with
// fakes: the open-turn marker, the session's agent and its open work, the rules, the transcript,
// the adapter's reading, the judgment record, and the provider calls.
import { lstat } from "node:fs/promises";

import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import { workRecordEventSchemaVersion, writerEventSchemaVersion } from "@lervo/event-contract";
import { openProjectStorage } from "@lervo/project-storage";
import { turnPromiseDoneWhen, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import {
  agentInstructionSubjects,
  agentWorkRecords,
  findTurnPrompt,
  lastWorkChange,
  noteUnrecordedTurnJudgment,
  readTurnJudgmentRecord,
  readTurnTranscript,
  readSendBackRecord,
  readUnrecordedTurnJudgments,
  readWorkLedger,
  sendBackTurnJudgment,
  writeTurnJudgments,
  type RuleSendBackRecord,
  type SendBackSession,
  type TurnJudgmentEntry,
  type TurnJudgmentRecord,
  type TurnPromiseWorkItem,
  type TurnTranscript,
} from "@lervo/repository-knowledge-runtime";

import {
  ownerRuleStandings,
  standingReadsWithin,
  type OwnerRuleStanding,
} from "./ended-owner-rules.js";
import { lookUpSessionAgent, type SessionAgentLookup } from "./session-agent.js";
import { knowledgeReading } from "./terminal-knowledge-reading.js";
import { sessionOpenTerminalTurn, type OpenTerminalTurn } from "./terminal-open-turns.js";
import { createdTranscriptStart } from "./transcript-own-start.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import type { AgentInstructionsPort } from "./turn-judgment-instructions.js";
import { turnJudgmentRules } from "./turn-judgment-rules.js";
import { sessionWrittenRecords } from "./turn-written-records.js";
import { answersOf } from "./work-answer-words.js";
import { moveHint, ownerHint, ownWork, waitHint } from "./work-own-records.js";

export interface TurnJudgmentStopPorts {
  marker(root: string, providerSessionDigest: string, now: Date): Promise<OpenTerminalTurn | null>;
  /** The session's agent: `none` only when the launch records read and name none. */
  agent(
    provider: TerminalIntegrationProvider,
    providerSessionId: string,
  ): Promise<SessionAgentLookup>;
  /**
   * The agent's open work records in every conversation, each with its done-when (ADR-0747,
   * ADR-1118), other agents' marked `others` (ADR-1131), and with `since` the records that closed after it, each with when it closed, for a
   * held turn judged whole again against the records open when it ended (ADR-0796). `through` is
   * the last work change they hold, by which a record brought since is told; null when the
   * repository keeps no work records yet. A store that cannot be read rejects.
   */
  openWork(
    root: string,
    agent: { agentId: string; conversationId: string },
    since: string | null,
  ): Promise<{ records: TurnPromiseWorkItem[]; through: number | null } | null>;
  /** Where a transcript created after the marker's prompt holds the session's own lines. */
  createdStart: typeof createdTranscriptStart;
  /** The records the agent wrote in a stretch (ADR-0877); a store that cannot be read rejects. */
  writtenRecords: typeof sessionWrittenRecords;
  rules: typeof turnJudgmentRules;
  /** The agent's own instructions in force, judged beside the rules (ADR-0852, section 3). */
  instructions: AgentInstructionsPort;
  /** How each rule stands now; `unknown` when that was not read `withinMs`. Never rejects. */
  standings(
    root: string,
    ruleIds: readonly string[],
    withinMs: number,
  ): Promise<(ruleId: string) => OwnerRuleStanding>;
  transcript(
    reading: Pick<KnowledgeDeliveryReading, "turnMessages">,
    path: string,
    start: number,
    end?: number,
  ): Promise<TurnTranscript | null>;
  /** The transcript's size now, which is where the turn a `Stop` ends stops; null when unknown. */
  transcriptEnd(path: string): Promise<number | null>;
  /**
   * The last line before `end` that the adapter's `turnPrompt` names a turn's prompt, with the
   * prompt's ID and where its line starts; null when none is found (`findTurnPrompt`).
   */
  turnPrompt(
    path: string,
    end: number,
    turnPrompt: (line: string) => string | null,
  ): Promise<{ id: string; offset: number } | null>;
  reading(provider: string): KnowledgeDeliveryReading | null;
  /** The record, or `unreadable` when it exists and cannot be read; never an empty stand-in. */
  readRecord(root: string, now: Date): Promise<TurnJudgmentRecord>;
  writeRecord(
    root: string,
    entries: readonly TurnJudgmentEntry[],
    options: {
      now: Date;
      waitMs: number;
      only?: "afterHold";
      readAs?: readonly TurnJudgmentEntry[];
      shape?: (taken: readonly TurnJudgmentEntry[]) => readonly TurnJudgmentEntry[];
    },
  ): Promise<readonly string[]>;
  noteUnrecorded(
    root: string,
    note: { at: string; sessionDigest: string; agentId: string | null },
  ): Promise<void>;
  readUnrecorded: typeof readUnrecordedTurnJudgments;
  /** The session's send-back record, or null for none; rejects when it cannot be read (ADR-0854). */
  sendBacks(root: string, session: SendBackSession): Promise<RuleSendBackRecord | null>;
  /** Sends back what a recorded judgment found, for the session its entry names. Never rejects. */
  sendBack: typeof sendBackTurnJudgment;
  openAsk: OpenTurnJudgmentAsk;
  /** The `performance.now()` clock, which hook deadlines use. */
  clock(): number;
  now(): Date;
}

async function agentOpenWork(
  root: string,
  agent: { agentId: string; conversationId: string },
  since: string | null,
): Promise<{ records: TurnPromiseWorkItem[]; through: number | null } | null> {
  const storage = await openProjectStorage(root);
  try {
    if (writerEventSchemaVersion(storage.writableEventSchemaVersion) < workRecordEventSchemaVersion)
      return null;
    // Read first, so a record opened between the two reads as brought since, never as read.
    const through = lastWorkChange(storage);
    const ledger = readWorkLedger(storage);
    const party = {
      kind: "agent" as const,
      agentId: agent.agentId,
      workspaceId: agent.conversationId,
    };
    const own = ownWork(ledger, party);
    const answers = await answersOf(ledger, own.move);
    const here = [
      ...own.move.map((record) => ({ record, state: moveHint(record, answers) })),
      ...own.waits.map((record) => ({ record, state: waitHint(record, party, own) })),
      ...own.forOwner.map((record) => ({
        record,
        state: `waits for the owner: ${ownerHint(record)}`,
      })),
      ...own.given.map((record) => ({
        record,
        state: record.worker.kind === "agent" ? `given to ${record.worker.agentId}` : "given out",
      })),
    ].map(({ record, state }): TurnPromiseWorkItem => ({
      itemId: record.itemId,
      title: record.title,
      doneWhen: turnPromiseDoneWhen(record.doneWhen),
      state,
      changedAt: ledger.changedAt.get(record.itemId) ?? record.createdAt,
    }));
    // This conversation's records say what each waits for, as `lervo work list` does. The agent's
    // others are read as the resident reads them: a promise is covered wherever its record is.
    const listed = new Set(here.map(({ itemId }) => itemId));
    const all = agentWorkRecords(ledger, agent.agentId, since, agent.conversationId);
    return { records: [...here, ...all.filter(({ itemId }) => !listed.has(itemId))], through };
  } finally {
    await storage.close();
  }
}

/** Every port but the provider call, which the provider hook entries pass in. */
export const defaultTurnJudgmentStopPorts: Omit<TurnJudgmentStopPorts, "openAsk"> = {
  marker: (root, digest, now) => sessionOpenTerminalTurn(root, digest, now),
  agent: (provider, providerSessionId) => lookUpSessionAgent(provider, providerSessionId),
  openWork: (root, agent, since) => agentOpenWork(root, agent, since),
  writtenRecords: sessionWrittenRecords,
  rules: turnJudgmentRules,
  instructions: agentInstructionSubjects,
  standings: (root, ruleIds, withinMs) =>
    ownerRuleStandings(root, ruleIds, standingReadsWithin(withinMs)),
  createdStart: createdTranscriptStart,
  transcript: readTurnTranscript,
  transcriptEnd: async (path) => {
    const stats = await lstat(path).catch(() => null);
    return stats?.isFile() ? stats.size : null;
  },
  turnPrompt: findTurnPrompt,
  reading: knowledgeReading,
  readRecord: readTurnJudgmentRecord,
  writeRecord: writeTurnJudgments,
  noteUnrecorded: noteUnrecordedTurnJudgment,
  readUnrecorded: readUnrecordedTurnJudgments,
  sendBacks: readSendBackRecord,
  sendBack: sendBackTurnJudgment,
  clock: () => performance.now(),
  now: () => new Date(),
};
