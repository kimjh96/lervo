// The ports, transcript, and judge the turn judgment's `Stop` tests share (ADR-0738, ADR-0747).
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { sha256 } from "@lervo/repository-knowledge";
import {
  noteUnrecordedTurnJudgment,
  readTurnJudgmentRecord,
  readSendBackRecord,
  readTurnJudgments,
  readUnrecordedTurnJudgments,
  sendBackTurnJudgment,
  writeTurnJudgments,
  type OwnerRuleTurnAsk,
  type TurnPromiseWorkItem,
} from "@lervo/repository-knowledge-runtime";

import type { OwnerRuleStanding } from "../src/ended-owner-rules.js";
import type { TurnJudgmentStopPorts } from "../src/turn-judgment-ports.js";

const roots: string[] = [];
/** Removes the roots the tests made. */
export async function removeRoots(): Promise<void> {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
}

export const RULE = {
  ruleId: "rule_c57d6e8be3fe72776cb83c26",
  contentHash: `sha256:${"c".repeat(64)}`,
  text: "Owner rule rule_c57d6e8be3fe72776cb83c26:\n# Conversation language is Korean without exception\n\nAll language in the conversation is Korean, without exception.",
};
/**
 * RULE as the rule set places it in `every_reply`, fixing the conversation language: its breaks
 * are counted and never held (ADR-0770).
 */
export const LANGUAGE: typeof RULE & { fixedLanguage: string } = { ...RULE, fixedLanguage: "ko" };
/** A second rule, broken by a message that carries a TODO marker. */
export const OTHER = {
  ruleId: "rule_0a7e0a7e0a7e0a7e0a7e0a7e",
  contentHash: `sha256:${"d".repeat(64)}`,
  text: "Owner rule rule_0a7e0a7e0a7e0a7e0a7e0a7e:\n# Never leave a TODO marker in a message\n\nNo message carries a TODO marker.",
};
export const assistant = (id: string, text: string) =>
  JSON.stringify({
    type: "assistant",
    message: { id, model: "m", content: [{ type: "text", text }] },
  });
export const now = new Date("2026-12-06T12:00:00.000Z");
/** Each session transcript's lines by path, so a Stop reads an earlier turn's own words. */
export const transcripts = new Map<string, string[]>();

/** Answers that name each English message of the turn, and a check that agrees with them. */
export function englishJudge(calls: string[]): OwnerRuleTurnAsk {
  return async ({ stage, request }) => {
    calls.push(stage);
    if (stage === "check")
      return { status: "answered", value: { schemaVersion: 1, verdict: "violation" } };
    const messages = (
      request as unknown as { untrustedTurn: { messages: { position: number; text: string }[] } }
    ).untrustedTurn.messages;
    const english = messages.filter((message) => !/[가-힣]/u.test(message.text));
    return {
      status: "answered",
      value: {
        schemaVersion: 1,
        kept: english.length === 0 ? [0] : [],
        notJudgeable: [],
        violated:
          english.length === 0
            ? []
            : [
                {
                  rule: 0,
                  violations: english.map((message) => ({
                    kind: "message",
                    index: message.position,
                    quote: message.text,
                  })),
                },
              ],
      },
    };
  };
}

/** Answers that the turn's first record breaks the first rule, or that it kept it with no record. */
export const recordJudge: OwnerRuleTurnAsk = async ({ stage, request }) => {
  if (stage === "check")
    return { status: "answered", value: { schemaVersion: 1, verdict: "violation" } };
  const [record] = (
    request as unknown as { untrustedTurn: { records: { position: number; doneWhen: string }[] } }
  ).untrustedTurn.records;
  const violations =
    record === undefined
      ? []
      : [{ kind: "record", index: record.position, quote: record.doneWhen }];
  return {
    status: "answered",
    value: {
      schemaVersion: 1,
      kept: record === undefined ? [0] : [],
      notJudgeable: [],
      violated: record === undefined ? [] : [{ rule: 0, violations }],
    },
  };
};

/**
 * Answers for RULE and OTHER: a message without Korean breaks RULE, and one with a TODO marker
 * breaks OTHER. Every check agrees, except a check of OTHER when `otherCheck` is `failed`.
 */
export function twoRuleJudge(otherCheck: "answered" | "failed" = "answered"): OwnerRuleTurnAsk {
  return async ({ stage, request }) => {
    if (stage === "check")
      return (request as unknown as { untrustedRule: string }).untrustedRule === OTHER.text &&
        otherCheck === "failed"
        ? { status: "failed", reason: "timeout" }
        : { status: "answered", value: { schemaVersion: 1, verdict: "violation" } };
    const { untrustedRules, untrustedTurn } = request as unknown as {
      untrustedRules: { position: number; text: string }[];
      untrustedTurn: { messages: { position: number; text: string }[] };
    };
    const breaks = (rule: string, message: string) =>
      rule === OTHER.text ? message.includes("TODO") : !/[가-힣]/u.test(message);
    const answers = untrustedRules.map((rule) => ({
      rule: rule.position,
      violations: untrustedTurn.messages
        .filter((message) => breaks(rule.text, message.text))
        .map((message) => ({ kind: "message", index: message.position, quote: message.text })),
    }));
    return {
      status: "answered",
      value: {
        schemaVersion: 1,
        kept: answers.filter((answer) => answer.violations.length === 0).map(({ rule }) => rule),
        notJudgeable: [],
        violated: answers.filter((answer) => answer.violations.length > 0),
      },
    };
  };
}

/** A transcript position in the fake transcript, whose offsets count lines. */
const position = (path: string, offset: number) => ({
  path,
  offset,
  device: "1",
  inode: "1",
  prefixBytes: Math.min(offset, 4096),
  prefixDigest: sha256(""),
});

export async function setUp(options: {
  lines: string[];
  ask?: OwnerRuleTurnAsk;
  /** The `performance.now()` value the ports report, relative to the hook's start at 0. */
  elapsedMs?: number;
  reading?: typeof claudeKnowledge;
  writeRecord?: TurnJudgmentStopPorts["writeRecord"];
  contextEventId?: string;
  /** The agent's open work; by default the repository keeps no work records (ADR-0747). */
  openWork?: (
    ...input: Parameters<TurnJudgmentStopPorts["openWork"]>
  ) => Promise<TurnPromiseWorkItem[] | null>;
  /** The last work change those records hold. */
  workThrough?: number;
  writtenRecords?: TurnJudgmentStopPorts["writtenRecords"];
  lastAssistantMessage?: string | null;
  /** Where the marker's own prompt is, and where a marker it replaced had started. */
  markerOffset?: number;
  judgeFrom?: number;
  /**
   * As at a session's first prompt: the transcript did not exist yet, so the marker names its path
   * as absent and records no position, and the `Stop` names the path (default false).
   */
  transcriptAbsent?: boolean;
  /** Where that transcript holds the session's own lines; its first line unless given. */
  createdStart?: number;
  /** The rules the turn selects; RULE alone by default. */
  rules?: (typeof RULE & { fixedLanguage?: string })[];
  /** The agent's own instructions in force; none by default (ADR-0852, section 3). */
  instructions?: TurnJudgmentStopPorts["instructions"];
  /** How a rule stands each time the `Stop` asks; every rule is in force by default. */
  standing?: (ruleId: string) => OwnerRuleStanding;
}) {
  // The first Stop's records close the turn's open-turn marker, as recordObservedTerminalTurn does.
  let markerClosed = false;
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-judgment-"));
  roots.push(root);
  const calls: string[] = [];
  let opened = 0;
  const transcript = { lines: options.lines };
  transcripts.set(resolve(root, "session.jsonl"), transcript.lines);
  const ports: TurnJudgmentStopPorts = {
    marker: async (_root, digest) =>
      markerClosed
        ? null
        : {
            provider: "claude",
            providerSessionDigest: digest,
            providerTurnDigest: null,
            contextEventId: options.contextEventId ?? "evt_turn000001",
            openedAt: now.toISOString(),
            ...(options.transcriptAbsent === true
              ? { transcript: null, transcriptAbsent: resolve(root, "session.jsonl") }
              : {
                  transcript: position(resolve(root, "session.jsonl"), options.markerOffset ?? 0),
                }),
            ...(options.judgeFrom === undefined
              ? {}
              : { judgeFrom: position(resolve(root, "session.jsonl"), options.judgeFrom) }),
          },
    agent: async () => ({
      status: "agent",
      agent: { agentId: "agt_noel", conversationId: "wsp_1" },
    }),
    instructions: options.instructions ?? (async () => []),
    openWork: async (...input) => {
      const records = (await options.openWork?.(...input)) ?? null;
      return records === null ? null : { records, through: options.workThrough ?? 0 };
    },
    writtenRecords: options.writtenRecords ?? (async () => []),
    // The turn's rules, and the text of each rule `include` names, as the store gives an earlier
    // turn's rules with them.
    rules: async ({ include }) => {
      const selected = options.rules ?? [RULE];
      const byId = new Map(selected.map((rule) => [rule.ruleId, rule]));
      for (const rule of [RULE, OTHER])
        if (include?.includes(rule.ruleId) === true && !byId.has(rule.ruleId))
          byId.set(rule.ruleId, rule);
      return { selected, byId };
    },
    // Each read answers for the rules it was asked about, as they stood when it read them.
    standings: async (_evidenceRoot, ruleIds) => {
      const read = new Map(
        ruleIds.map((ruleId) => [ruleId, options.standing?.(ruleId) ?? "in_force"] as const),
      );
      return (ruleId) => read.get(ruleId) ?? "unknown";
    },
    transcript: async (_reading, path, start, end) => {
      const lines = transcripts.get(path) ?? [];
      // A line's place is its position: the fixture's transcript offsets count lines.
      const read = lines.slice(start, end);
      return {
        lines: read,
        starts: read.map((_, at) => start + at),
        from: start,
        end: end ?? lines.length,
        earlierNotRead: false,
      };
    },
    createdStart: async () => options.createdStart ?? 0,
    transcriptEnd: async (path) => transcripts.get(path)?.length ?? null,
    turnPrompt: async (path, end, turnPrompt) => {
      const lines = (transcripts.get(path) ?? []).slice(0, end);
      for (let at = lines.length - 1; at >= 0; at -= 1) {
        const id = turnPrompt(lines[at]!);
        if (id !== null) return { id, offset: at };
      }
      return null;
    },
    reading: () => options.reading ?? claudeKnowledge,
    readRecord: readTurnJudgmentRecord,
    writeRecord: options.writeRecord ?? writeTurnJudgments,
    noteUnrecorded: noteUnrecordedTurnJudgment,
    readUnrecorded: readUnrecordedTurnJudgments,
    sendBacks: readSendBackRecord,
    sendBack: sendBackTurnJudgment,
    openAsk: async () => {
      opened += 1;
      return {
        judge: { provider: "claude", model: "haiku" },
        ask: options.ask ?? englishJudge(calls),
      };
    },
    clock: () => options.elapsedMs ?? 1_000,
    now: () => now,
  };
  const input = {
    evidenceRoot: root,
    executionRoot: root,
    provider: "claude" as const,
    providerSessionId: "session-1",
    lastAssistantMessage: options.lastAssistantMessage ?? null,
    startedAt: 0,
    answerWaits: true,
    ...(options.transcriptAbsent === true
      ? { transcriptPath: resolve(root, "session.jsonl") }
      : {}),
  };
  const closeMarker = () => {
    markerClosed = true;
  };
  return { root, ports, input, calls, transcript, opened: () => opened, closeMarker };
}

export const record = async (root: string) => readTurnJudgments(root, now);

/**
 * A `sendBack` port whose write fails, as when the send-back record cannot be written: what the
 * judgment found stays on its entry for the next `Stop` to hold (ADR-0854).
 */
export const sendBackUnwritten = async () => "unwritten" as const;
