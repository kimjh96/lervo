// ADR-0928: while a lesson comparison trial runs, a consequential call of an agent that holds
// lessons is refused once in the turns the trial compares, so the agent reads the step it drafted
// against those lessons before the step runs. The agent's own next request does the comparing: no
// model is asked here. The call is only counted in the turns the trial leaves alone. Outside a
// trial this reads one absent file and does nothing.
import { isAgentMemoryItemId, sha256 } from "@lervo/repository-knowledge";
import {
  coverCall,
  lessonTrialRuns,
  readLessonComparisonTrial,
  updateLessonComparison,
  withoutUnansweredHold,
  type LessonComparisonSession,
} from "@lervo/repository-knowledge-runtime";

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

export interface LessonComparisonInput extends LessonComparisonSession {
  evidenceRoot: string;
  agentId: string;
  transcriptPath: string;
  toolUseId: string | null;
  toolName: string;
  toolInput: unknown;
  kinds: readonly string[];
  now: Date;
}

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
): Promise<string | null> {
  const { evidenceRoot, provider, providerSessionId, now } = input;
  const trial = await readLessonComparisonTrial(evidenceRoot);
  if (trial === null || !lessonTrialRuns(trial, now)) return null;
  const [lessons, open] = await Promise.all([
    lessonsHeld(input),
    sessionOpenTerminalTurn(evidenceRoot, sha256(`${provider}\0${providerSessionId}`), now),
  ]);
  if (lessons === 0 || !waiting()) return null;
  const session = { provider, providerSessionId };
  const digest = sha256(`${input.toolName}\0${JSON.stringify(input.toolInput)}`);
  const turn = open === null ? null : { key: open.contextEventId, openedAt: open.openedAt };
  const held = await updateLessonComparison(
    evidenceRoot,
    session,
    (current) => {
      if (!waiting()) return { record: null, result: false };
      const covered = coverCall(current, { ...input, trialId: trial.id, turn, lessons, digest });
      return { record: covered.record, result: covered.held };
    },
    { waitMs: LOCK_WAIT_MS },
  );
  if (!held) return null;
  if (waiting()) return LESSON_COMPARISON_REQUEST;
  // The hook answered without this refusal, so the call ran: nothing was compared.
  await updateLessonComparison(
    evidenceRoot,
    session,
    (current) => ({
      record:
        current === null || turn === null
          ? null
          : withoutUnansweredHold(current, { turnKey: turn.key, digest, at: now.toISOString() }),
      result: undefined,
    }),
    { waitMs: LOCK_WAIT_MS },
  );
  return null;
}

/**
 * The reason that refuses this call once, or null, within the comparison's share of the tool hook.
 * Past its share, or once the hook stops `answering`, the call runs and its hold is taken back;
 * work past it is reported abandoned as `lesson_comparison`. Never throws: a trial or a record
 * that does not read holds nothing, and `lervo knowledge lesson-comparison report` says it.
 */
export function comparisonWithinHook(
  input: LessonComparisonInput,
  answering: () => boolean,
): Promise<string | null> {
  if (input.kinds.length === 0) return Promise.resolve(null);
  return withinTerminalDeadline(
    performance.now() + LESSON_COMPARISON_BUDGET_MS,
    "lesson_comparison",
    (abandoned) => compare(input, () => !abandoned.aborted && answering()),
  ).catch(() => null);
}
