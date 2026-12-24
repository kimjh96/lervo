// `injected` from adapter evidence only (ADR-0687, delivery, "Observing injection and use"): after a
// turn, a detached process reads each session's provider transcript from where its deliveries were
// made and records which loaded rules reached the model whole. Hooks never parse transcripts.
// Every waiting delivery ends with a record: what the transcript showed, or unknown after a day
// (ADR-0900).
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { knowledgeRuleDeliveredText, sha256 } from "@lervo/repository-knowledge";
import {
  agentMemoryWritable,
  knowledgeStoreWritable,
  readAgentMemory,
  readDeliverableKnowledgeRules,
  recordKnowledgeDeliveryObservation,
} from "@lervo/repository-knowledge-runtime";

import {
  clearKnowledgeObserverFailures,
  keepKnowledgeObserverStep,
  knowledgeObserverFailureCode,
} from "./knowledge-observer-failures.js";
import { withKnowledgeObserver } from "./terminal-knowledge-observer-lock.js";
import { knowledgeReading } from "./terminal-knowledge-reading.js";
import {
  listPendingKnowledgeObservations,
  MAXIMUM_OBSERVATION_WAIT_MS,
  removePendingKnowledgeObservations,
  type PendingKnowledgeObservation,
  type WaitingKnowledgeObservation,
} from "./terminal-knowledge-pending-observations.js";
import {
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";
import {
  readTranscriptContexts,
  type TranscriptContexts,
} from "./terminal-knowledge-transcript.js";
import { withoutUnobservedDeliveries } from "./terminal-knowledge-unobserved.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { listEndedTurns, recordEndedTurnRuleChecks } from "./terminal-turn-rules-record.js";

interface CurrentKnowledge {
  rules: ReadonlyMap<string, { contentHash: string; text: string }>;
  /** Each current memory entry: its content hash, its subject line, and its text (ADR-0693). */
  memory: ReadonlyMap<string, { contentHash: string; subjectLine: string; text: string }>;
}

interface SettledObservation {
  pending: PendingKnowledgeObservation;
  observed: string[];
  unknown: string[];
  observedMemory: string[];
  unknownMemory: string[];
}

/**
 * Which pending deliveries can be settled, and for each the rules the transcript shows. One made
 * for a call is settled once the transcript records that call's result, which no text given for the
 * call follows; one made for no call, once the transcript grew past it; either after a day without
 * that. One that ends a prompt's answer waits for a hook context after it, since the prompt's own
 * line is written before the answer's, and nothing from the session's next prompt on shows it
 * (ADR-0931). A rule is observed only when its text, as
 * delivered, appears whole in context the model received after the delivery; a rule whose text
 * changed since cannot be matched and stays unknown.
 */
export function settleKnowledgeObservations(input: {
  pending: readonly PendingKnowledgeObservation[];
  /** The transcript's prompts, listed after it was read, so each context it holds has its prompt. */
  prompts: readonly PendingKnowledgeObservation[];
  /** Null when the transcript did not read. */
  transcript: TranscriptContexts | null;
  current: CurrentKnowledge;
  now: Date;
}): SettledObservation[] {
  const { transcript, current } = input;
  const contextsOf = (entry: PendingKnowledgeObservation) => {
    const end = nextPromptOffset(entry, input.prompts);
    return (transcript?.contexts ?? []).filter(
      ({ at }) => at >= entry.transcriptOffset && at < end,
    );
  };
  const passed = (entry: PendingKnowledgeObservation): boolean => {
    if (transcript === null) return false;
    if (entry.toolUseId !== undefined) return transcript.answered.has(entry.toolUseId);
    return endsPrompt(entry)
      ? contextsOf(entry).length > 0 || transcript.end >= nextPromptOffset(entry, input.prompts)
      : transcript.end > entry.transcriptOffset;
  };
  return input.pending
    .filter((entry) => passed(entry) || waitedOut(entry.deliveredAt, input.now))
    .map((entry) => {
      const contexts = contextsOf(entry);
      const shown = (text: string | null) =>
        text !== null && contexts.some((context) => context.text.includes(text));
      const settled: SettledObservation = {
        pending: entry,
        observed: [],
        unknown: [],
        observedMemory: [],
        unknownMemory: [],
      };
      // A rule both loaded and in the ending is recorded once, observed when either was shown.
      const rules = new Map<string, boolean>();
      for (const { ruleId, contentHash } of [...entry.rules, ...(entry.endingRules ?? [])]) {
        const rule = current.rules.get(ruleId);
        const text = rule?.contentHash === contentHash ? rule.text.trim() : null;
        rules.set(ruleId, rules.get(ruleId) === true || shown(text));
      }
      for (const [ruleId, found] of rules)
        (found ? settled.observed : settled.unknown).push(ruleId);
      // A memory entry is observed when what was delivered, its subject line or its text, appears.
      for (const { itemId, contentHash, form } of entry.memory ?? []) {
        const item = current.memory.get(itemId);
        const text =
          item?.contentHash === contentHash
            ? form === "text"
              ? item.text
              : item.subjectLine
            : null;
        (shown(text) ? settled.observedMemory : settled.unknownMemory).push(itemId);
      }
      return settled;
    });
}

/** Whether a delivery is a prompt's ending: one made for no call that carries the ending's rules. */
const endsPrompt = (entry: PendingKnowledgeObservation): boolean =>
  entry.endingRules !== undefined && entry.toolUseId === undefined;

/**
 * Where the prompt after a prompt's ending begins, which ends what can show that ending. Any other
 * delivery has no such end, nor has the last prompt.
 */
function nextPromptOffset(
  entry: PendingKnowledgeObservation,
  prompts: readonly PendingKnowledgeObservation[],
): number {
  if (!endsPrompt(entry)) return Number.POSITIVE_INFINITY;
  const madeAt = Date.parse(entry.deliveredAt);
  return Math.min(
    ...prompts
      .filter((prompt) => endsPrompt(prompt) && Date.parse(prompt.deliveredAt) > madeAt)
      .map(({ transcriptOffset }) => transcriptOffset),
  );
}

const waitedOut = (deliveredAt: string | number, now: Date): boolean =>
  now.getTime() - new Date(deliveredAt).getTime() >= MAXIMUM_OBSERVATION_WAIT_MS;

const transcriptKey = (entry: WaitingKnowledgeObservation): string =>
  [entry.provider, entry.providerSessionId, entry.transcriptPath].join("\0");

/**
 * The prompts that wait on the transcript `waiting` shares. A prompt's hook leaves its file before
 * it answers, so a list read after the transcript names the prompt of every context in it.
 */
async function promptsOf(
  evidenceRoot: string,
  waiting: readonly WaitingKnowledgeObservation[],
): Promise<PendingKnowledgeObservation[]> {
  if (!waiting.some(({ pending }) => endsPrompt(pending))) return [];
  const key = transcriptKey(waiting[0]!);
  return (await listPendingKnowledgeObservations(evidenceRoot)).waiting
    .filter((entry) => transcriptKey(entry) === key && endsPrompt(entry.pending))
    .map(({ pending }) => pending);
}

/** The waiting deliveries of each session's transcript, which one read settles together. */
function byTranscript(
  waiting: readonly WaitingKnowledgeObservation[],
): WaitingKnowledgeObservation[][] {
  const groups = new Map<string, WaitingKnowledgeObservation[]>();
  for (const entry of waiting) {
    const key = transcriptKey(entry);
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return [...groups.values()];
}

/**
 * Settles one transcript's waiting deliveries. The record comes first, then the session's delivered
 * set, then the waiting files, so a run that fails between them leaves the delivery to the next
 * one. A transcript that does not read is thrown after the deliveries that waited a day are settled.
 */
async function observeTranscript(
  evidenceRoot: string,
  waiting: readonly WaitingKnowledgeObservation[],
  record: (settled: SettledObservation, name: string) => void,
  current: CurrentKnowledge,
  now: Date,
): Promise<void> {
  const { provider, providerSessionId, transcriptPath } = waiting[0]!;
  const { modelContexts, answeredCalls } = knowledgeReading(provider) ?? {};
  let failure: { error: unknown } | null = null;
  const transcript =
    modelContexts === undefined
      ? null
      : await readTranscriptContexts(
          transcriptPath,
          Math.min(...waiting.map(({ pending }) => pending.transcriptOffset)),
          { modelContexts, ...(answeredCalls === undefined ? {} : { answeredCalls }) },
        ).catch((error: unknown) => {
          failure = { error };
          return null;
        });
  const settled = settleKnowledgeObservations({
    pending: waiting.map(({ pending }) => pending),
    prompts: await promptsOf(evidenceRoot, waiting),
    transcript,
    current,
    now,
  });
  const names = new Map(waiting.map(({ pending, name }) => [pending, name]));
  const done = settled.map((entry) => ({ entry, name: names.get(entry.pending)! }));
  for (const { entry, name } of done) record(entry, name);
  if (settled.length > 0) {
    const session = await readTerminalKnowledgeSession(evidenceRoot, provider, providerSessionId);
    // What the transcript did not show leaves the delivered set, so the next delivery sends it again.
    const repaired = withoutUnobservedDeliveries(session, settled).session;
    if (repaired !== session)
      await writeTerminalKnowledgeSession(evidenceRoot, provider, providerSessionId, repaired);
    await removePendingKnowledgeObservations(
      evidenceRoot,
      done.map(({ name }) => name),
    );
  }
  if (failure !== null) throw (failure as { error: unknown }).error;
}

/**
 * Records `knowledge.delivery.observed` for every delivery of this checkout's sessions that its
 * transcript can settle, and each ended turn's `knowledge.turn.rules_checked` (pli_c15a8772), and
 * returns how many deliveries it observed. Below writer schema 19 nothing can be recorded, so the
 * deliveries and ended turns stay pending. A failed run, rule check record, or session is kept in
 * `knowledge-observer-failures` until that step next succeeds or nothing waits on any step
 * (pli_85ab3e21); a failed run is also thrown, together with the failure to keep it when that fails
 * too, and only a checkout whose roots do not resolve has nowhere to keep it.
 */
export async function observeTerminalKnowledgeDeliveries(cwd: string, now = new Date()) {
  const { evidenceRoot, executionRoot } = await resolveTerminalRoots(cwd);
  let recorded: number | null;
  try {
    const pending = await listPendingKnowledgeObservations(evidenceRoot);
    if (
      pending.waiting.length + pending.unreadable.length === 0 &&
      (await listEndedTurns(evidenceRoot)).length === 0
    ) {
      // Nothing waits on any step, so no kept failure still holds anything back.
      await clearKnowledgeObserverFailures(evidenceRoot);
      return 0;
    }
    // One observer per checkout; another one running settles the same deliveries.
    recorded = await withKnowledgeObserver(evidenceRoot, () =>
      observeAsTheObserver(evidenceRoot, executionRoot, pending, now),
    );
  } catch (error) {
    // pli_85ab3e21: nobody reads a detached run's output, so its failure is kept for the report.
    // When it cannot be kept either, both failures are thrown, the run's first.
    await keepKnowledgeObserverStep(
      evidenceRoot,
      "observer",
      knowledgeObserverFailureCode(error),
      now,
    ).catch((keepError: unknown) => {
      throw new AggregateError(
        [error, keepError],
        "Lervo could not observe knowledge deliveries, and could not keep that failure",
      );
    });
    throw error;
  }
  // A run that found the slot held observed nothing, so it neither failed nor succeeded.
  if (recorded !== null) await keepKnowledgeObserverStep(evidenceRoot, "observer", null, now);
  return recorded ?? 0;
}

/** What the checkout's one observer records, while it holds the observer slot. */
async function observeAsTheObserver(
  evidenceRoot: string,
  executionRoot: string,
  { waiting, unreadable }: Awaited<ReturnType<typeof listPendingKnowledgeObservations>>,
  now: Date,
): Promise<number> {
  const storage = await openKnowledgeStoreStorage(evidenceRoot);
  try {
    if (!knowledgeStoreWritable(storage)) return 0;
    await keepKnowledgeObserverStep(
      evidenceRoot,
      "rule_checks",
      await recordEndedTurnRuleChecks(storage, evidenceRoot, now).then(
        () => null,
        knowledgeObserverFailureCode,
      ),
      now,
    );
    const rules = await readDeliverableKnowledgeRules(storage, executionRoot);
    // Delivery shows a rule without its frontmatter; that text appears whole in what reached the
    // model, as it does inside an earlier delivery that still carried the frontmatter.
    const currentRules: CurrentKnowledge["rules"] = new Map(
      rules.rules.map((rule) => [
        rule.ruleId,
        { contentHash: rule.contentHash, text: knowledgeRuleDeliveredText(rule.text) },
      ]),
    );
    const currentMemory: CurrentKnowledge["memory"] = new Map(
      (agentMemoryWritable(storage) ? (await readAgentMemory(storage, null)).entries : []).map(
        (stored) => [
          stored.itemId,
          {
            contentHash: stored.contentHash,
            subjectLine: `${stored.entry.kind} ${stored.entry.subject}`,
            text: stored.entry.text,
          },
        ],
      ),
    );
    let recorded = 0;
    // A session that fails leaves the others observed; the first failure's code is kept.
    let sessionFailure: string | null = null;
    for (const transcript of byTranscript(waiting)) {
      const { providerSessionId } = transcript[0]!;
      // The waiting file names the delivery, so a run that recorded one and then failed leaves the
      // next nothing to record again, and no two deliveries share a record.
      const record = (settled: SettledObservation, name: string): void => {
        const isNew = recordKnowledgeDeliveryObservation(
          storage,
          {
            sessionDigest: sha256(providerSessionId),
            turnDigest: settled.pending.turnDigest,
            version: settled.pending.version,
            observedRuleIds: settled.observed,
            unknownRuleIds: settled.unknown,
            observedMemoryIds: settled.observedMemory,
            unknownMemoryIds: settled.unknownMemory,
          },
          now,
          name,
        );
        if (isNew) recorded += 1;
      };
      await observeTranscript(
        evidenceRoot,
        transcript,
        record,
        { rules: currentRules, memory: currentMemory },
        now,
      ).catch((error: unknown) => {
        sessionFailure ??= knowledgeObserverFailureCode(error);
      });
    }
    // A waiting file that does not read names no delivery to record, so it is kept as a failure for
    // a day and then removed.
    if (unreadable.length > 0)
      sessionFailure ??= knowledgeObserverFailureCode(unreadable[0]!.error);
    await removePendingKnowledgeObservations(
      evidenceRoot,
      unreadable.filter(({ at }) => waitedOut(at, now)).map(({ name }) => name),
    );
    if (waiting.length + unreadable.length > 0)
      await keepKnowledgeObserverStep(evidenceRoot, "session", sessionFailure, now);
    return recorded;
  } finally {
    await storage.close();
  }
}
