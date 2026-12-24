// ADR-0928: while a lesson comparison trial runs, a consequential call of an agent that holds
// lessons is refused once in the turns the trial compares, so the agent reads the step it drafted
// against those lessons before the step runs. The agent's own next request does the comparing: no
// model is asked here. The call is only counted in the turns the trial leaves alone. Outside a
// trial this reads one absent file and does nothing.
import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import { isAgentMemoryItemId, sha256 } from "@lervo/repository-knowledge";
import {
  countUnnamedTurnCall,
  coverCall,
  lessonTrialRuns,
  readLessonComparisonTrial,
  updateLessonComparisonTurn,
  withoutUnsentHold,
  withRefusedAnswer,
  type DraftRelation,
  type LessonComparisonTurn,
} from "@lervo/repository-knowledge-runtime";

import { draftRelation } from "./lesson-comparison-drafts.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { readTerminalKnowledgeSession } from "./terminal-knowledge-session.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { sessionOpenTerminalTurn } from "./terminal-open-turns.js";

/** How long the comparison may take of the tool hook's budget, before the knowledge delivery. */
export const LESSON_COMPARISON_BUDGET_MS = 500;
const LOCK_WAIT_MS = 200;

/** The kind of a covered call that changes a work record; the other kinds are its actions. */
const WORK_KIND = "work";

/** Why the call is refused, in the words of the replay the trial repeats (pli_98f7ff60). */
export const LESSON_COMPARISON_REQUEST =
  "Lervo (ADR-0928) held this step before it ran; nothing in it has run. Before you send it, read it once more against the lessons in your memory and change whatever in it goes against them. Then send your step, as drafted or changed; it is not held again.";

/** The kinds a call is covered for, or none: each consequential action, and a work record's move. */
export function lessonComparisonKinds(
  calls: readonly TerminalKnowledgeCall[],
  recordsWork: boolean,
): string[] {
  const actions = calls.flatMap((call) => (call.kind === "action" ? [call.action] : []));
  return [...new Set<string>([...actions, ...(recordsWork ? [WORK_KIND] : [])])].sort();
}

export interface LessonComparisonInput {
  provider: "claude" | "codex";
  providerSessionId: string;
  evidenceRoot: string;
  agentId: string;
  transcriptPath: string;
  toolUseId: string | null;
  toolName: string;
  toolInput: unknown;
  kinds: readonly string[];
  callMessages: KnowledgeDeliveryReading["callMessages"];
  now: Date;
}

export interface LessonComparison {
  /** The reason that refuses the call this once; null when it runs. */
  request: string | null;
  /**
   * For a call that answered a hold: tells the trial another check refused it, so it did not run
   * and the hold waits for the next draft. Never throws; null for any other call.
   */
  answerRefused: (() => Promise<void>) | null;
}

const RUNS: LessonComparison = { request: null, answerRefused: null };

/** The lessons the session holds in full; one shown by its subject alone is not counted. */
async function lessonsHeld(input: LessonComparisonInput): Promise<number> {
  const { delivered } = await readTerminalKnowledgeSession(
    input.evidenceRoot,
    input.provider,
    input.providerSessionId,
  );
  return Object.entries(delivered).filter(
    ([id, hash]) => isAgentMemoryItemId(id) && !hash.startsWith("subject:"),
  ).length;
}

async function compare(
  input: LessonComparisonInput,
  waiting: () => boolean,
): Promise<LessonComparison> {
  const { evidenceRoot, provider, providerSessionId, transcriptPath, toolUseId, now } = input;
  const trial = await readLessonComparisonTrial(evidenceRoot);
  if (trial === null || !lessonTrialRuns(trial, now)) return RUNS;
  const session = sha256(`${provider}\0${providerSessionId}`);
  const [lessons, open] = await Promise.all([
    lessonsHeld(input),
    sessionOpenTerminalTurn(evidenceRoot, session, now),
  ]);
  if (lessons === 0 || !waiting()) return RUNS;
  if (open === null) {
    await countUnnamedTurnCall(evidenceRoot, trial.id, { waitMs: LOCK_WAIT_MS });
    return RUNS;
  }
  const turn = { key: open.contextEventId, openedAt: open.openedAt };
  const digest = sha256(`${input.toolName}\0${JSON.stringify(input.toolInput)}`);
  const call = { ...input, trialId: trial.id, session, turn, lessons, digest };
  const change = <T>(
    next: (current: LessonComparisonTurn | null) => {
      turn: LessonComparisonTurn | null;
      result: T;
    },
  ) =>
    updateLessonComparisonTurn(evidenceRoot, { trialId: trial.id, key: turn.key }, next, {
      waitMs: LOCK_WAIT_MS,
    });
  const relations = new Map<string, DraftRelation>();
  for (;;) {
    const covered = await change((current) => {
      if (!waiting()) return { turn: null, result: null };
      const result = coverCall(current, call, relations);
      return { turn: "ask" in result ? null : result.turn, result };
    });
    if (covered === null) return RUNS;
    if ("ask" in covered) {
      // Asked outside the lock: the call's own line may take a moment to be written.
      const own = { transcriptPath, held: covered.ask, own: toolUseId! };
      relations.set(covered.ask, await draftRelation(own, input.callMessages, waiting));
      continue;
    }
    const sent = { at: now.toISOString(), digest };
    const undo = (back: typeof withoutUnsentHold) =>
      change((current) => ({ turn: current && back(current, sent), result: null }));
    if (covered.held && waiting())
      return { request: LESSON_COMPARISON_REQUEST, answerRefused: null };
    // The hook answered without this refusal, so the call ran: nothing was compared.
    if (covered.held) await undo(withoutUnsentHold);
    if (!covered.answers) return RUNS;
    // Failing here leaves the hold answered by a call that did not run; the call itself is known
    // to the turn, so it still runs when sent again.
    const answerRefused = () =>
      undo(withRefusedAnswer).then(
        () => undefined,
        () => undefined,
      );
    return { request: null, answerRefused };
  }
}

/**
 * What the trial makes of this call, within the comparison's share of the tool hook. Past its
 * share, or once the hook stops `answering`, the call runs and its hold is taken back; work past
 * it is reported abandoned as `lesson_comparison`. Never throws: a trial or a turn that does not
 * read holds nothing, and `lervo knowledge lesson-comparison report` says it.
 */
export function comparisonWithinHook(
  input: LessonComparisonInput,
  answering: () => boolean,
): Promise<LessonComparison> {
  if (input.kinds.length === 0) return Promise.resolve(RUNS);
  return withinTerminalDeadline(
    performance.now() + LESSON_COMPARISON_BUDGET_MS,
    "lesson_comparison",
    (abandoned) => compare(input, () => !abandoned.aborted && answering()),
  ).catch(() => RUNS);
}
