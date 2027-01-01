// `injected` from adapter evidence only (ADR-0687, delivery, "Observing injection and use"): after a
// turn, a detached process reads each session's provider transcript from where its deliveries were
// made and records which loaded rules reached the model whole. Hooks never parse transcripts.
// Every waiting delivery ends with a record: what the transcript showed, or unknown after a day
// (ADR-0900).
import {
  knowledgeRuleDeliveredText,
  knowledgeRuleDeliveredToken,
  knowledgeRulePartsNote,
  sha256,
} from "@lervo/repository-knowledge";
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
import { endsPrompt, pairPromptContexts } from "./terminal-knowledge-prompt-contexts.js";
import {
  knowledgeSubagentKey,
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
import { openHookKnowledgeStore } from "./terminal-kept-knowledge-stores.js";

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
 * that. One that ends a prompt's answer is shown only by the one context paired with it, and is
 * settled once the model answered that prompt or a later one (ADR-0931). A rule is observed only when its text, as
 * delivered, appears whole in context the model received after the delivery; a rule whose text
 * changed since cannot be matched and stays unknown.
 */
export function settleKnowledgeObservations(input: {
  pending: readonly PendingKnowledgeObservation[];
  /** The transcript's prompts, those of `pending` and any that came while it was read. */
  prompts: readonly PendingKnowledgeObservation[];
  /** Null when the transcript did not read. */
  transcript: TranscriptContexts | null;
  current: CurrentKnowledge;
  now: Date;
}): SettledObservation[] {
  const { transcript, current } = input;
  const ruleText = ({ ruleId, contentHash }: { ruleId: string; contentHash: string }) => {
    const rule = current.rules.get(ruleId);
    return rule?.contentHash === contentHash ? rule.text.trim() : null;
  };
  const paired = pairPromptContexts(input.prompts, transcript, (entry, context) =>
    (entry.endingRules ?? []).some((rule) => {
      const text = ruleText(rule);
      return text !== null && context.includes(text);
    }),
  );
  const contextsOf = (entry: PendingKnowledgeObservation): string[] => {
    if (endsPrompt(entry)) return [paired.contexts.get(entry) ?? []].flat();
    return (transcript?.contexts ?? [])
      .filter(({ at }) => at >= entry.transcriptOffset)
      .map(({ text }) => text);
  };
  const passed = (entry: PendingKnowledgeObservation): boolean => {
    if (transcript === null) return false;
    if (entry.toolUseId !== undefined) return transcript.answered.has(entry.toolUseId);
    return endsPrompt(entry) ? paired.answered.has(entry) : transcript.end > entry.transcriptOffset;
  };
  return input.pending
    .filter((entry) => passed(entry) || waitedOut(entry.deliveredAt, input.now))
    .map((entry) => {
      const contexts = contextsOf(entry);
      const shown = (text: string | null) =>
        text !== null && contexts.some((context) => context.includes(text));
      const settled: SettledObservation = {
        pending: entry,
        observed: [],
        unknown: [],
        observedMemory: [],
        unknownMemory: [],
      };
      // A rule both loaded and in the ending is recorded once, observed when either was shown.
      const rules = new Map<string, boolean>();
      for (const rule of [...entry.rules, ...(entry.endingRules ?? [])])
        rules.set(rule.ruleId, rules.get(rule.ruleId) === true || shown(ruleText(rule)));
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

const waitedOut = (deliveredAt: string | number, now: Date): boolean =>
  now.getTime() - new Date(deliveredAt).getTime() >= MAXIMUM_OBSERVATION_WAIT_MS;

const transcriptKey = (entry: WaitingKnowledgeObservation): string =>
  [entry.provider, entry.providerSessionId, entry.subagentId ?? "", entry.transcriptPath].join(
    "\0",
  );

/**
 * The prompts of the transcript `waiting` shares: those in it, and those that wait now. A prompt's
 * hook leaves its file before it answers, so with a list read after the transcript, every context
 * in it has its prompt here.
 */
async function promptsOf(
  evidenceRoot: string,
  waiting: readonly WaitingKnowledgeObservation[],
): Promise<PendingKnowledgeObservation[]> {
  if (!waiting.some(({ pending }) => endsPrompt(pending))) return [];
  const key = transcriptKey(waiting[0]!);
  const known = new Set(waiting.map(({ name }) => name));
  const came = (await listPendingKnowledgeObservations(evidenceRoot)).waiting.filter(
    (entry) => transcriptKey(entry) === key && !known.has(entry.name),
  );
  return [...waiting, ...came].map(({ pending }) => pending).filter(endsPrompt);
}

/** The waiting deliveries of each context's transcript, which one read settles together. */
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
 * Settles one transcript's waiting deliveries. The record comes first, then the context's delivered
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
  const { provider, providerSessionId, subagentId, transcriptPath } = waiting[0]!;
  const reading = knowledgeReading(provider);
  const modelContexts = reading?.modelContexts;
  let failure: { error: unknown } | null = null;
  const transcript =
    modelContexts === undefined
      ? null
      : await readTranscriptContexts(
          transcriptPath,
          Math.min(...waiting.map(({ pending }) => pending.transcriptOffset)),
          { ...reading, modelContexts },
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
    const subagentKey = subagentId === undefined ? null : knowledgeSubagentKey(subagentId);
    const session = await readTerminalKnowledgeSession(
      evidenceRoot,
      provider,
      providerSessionId,
      subagentKey,
    );
    // What the transcript did not show leaves the delivered set, so the next delivery sends it again.
    const repaired = withoutUnobservedDeliveries(session, settled).session;
    if (repaired !== session)
      await writeTerminalKnowledgeSession(
        evidenceRoot,
        provider,
        providerSessionId,
        repaired,
        now,
        subagentKey,
      );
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
  const storage = await openHookKnowledgeStore(evidenceRoot);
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
        {
          contentHash: knowledgeRuleDeliveredToken(rule),
          text: `${knowledgeRuleDeliveredText(rule.text)}${knowledgeRulePartsNote(rule)}`,
        },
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
