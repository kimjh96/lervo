// `injected` from adapter evidence only (ADR-0687, delivery, "Observing injection and use"): after a
// turn, a detached process reads each session's provider transcript from where its deliveries were
// made and records which loaded rules reached the model whole. Hooks never parse transcripts.
import { constants } from "node:fs";
import { open } from "node:fs/promises";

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
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";
import type {
  PendingKnowledgeObservation,
  TerminalKnowledgeObservation,
} from "./terminal-pending-observation.js";
import { withoutUnobservedDeliveries } from "./terminal-knowledge-unobserved.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { listEndedTurns, recordEndedTurnRuleChecks } from "./terminal-turn-rules-record.js";

/** The most transcript one session's observation reads; a longer stretch leaves the rest unknown. */
const MAXIMUM_TRANSCRIPT_BYTES = 16 * 1024 * 1024;

/** The transcript from `offset`, whole lines only, or null when it cannot be read safely. */
async function transcriptLines(
  path: string,
  offset: number,
): Promise<{ size: number; lines: string[] } | null> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stats = await handle.stat();
    if (!stats.isFile()) return null;
    const length = Math.max(0, Math.min(stats.size - offset, MAXIMUM_TRANSCRIPT_BYTES));
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, offset);
    return { size: stats.size, lines: buffer.toString("utf8").split("\n") };
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/**
 * Which pending deliveries the transcript can now settle, and for each the rules it shows. A rule
 * is observed only when its text, as delivered, appears whole in context the model received; a
 * rule whose text changed since cannot be matched and stays unknown.
 */
export function settleKnowledgeObservations(input: {
  pending: readonly PendingKnowledgeObservation[];
  transcriptSize: number;
  contexts: readonly string[];
  currentRules: ReadonlyMap<string, { contentHash: string; text: string }>;
  /** Each current memory entry: its content hash, its subject line, and its text (ADR-0693). */
  currentMemory?: ReadonlyMap<string, { contentHash: string; subjectLine: string; text: string }>;
}): {
  pending: PendingKnowledgeObservation;
  observed: string[];
  unknown: string[];
  observedMemory: string[];
  unknownMemory: string[];
}[] {
  return input.pending
    .filter((entry) => input.transcriptSize > entry.transcriptOffset)
    .map((entry) => {
      const observed: string[] = [];
      const unknown: string[] = [];
      for (const { ruleId, contentHash } of entry.rules) {
        const current = input.currentRules.get(ruleId);
        const text = current?.contentHash === contentHash ? current.text.trim() : null;
        if (text !== null && input.contexts.some((context) => context.includes(text)))
          observed.push(ruleId);
        else unknown.push(ruleId);
      }
      // A memory entry is observed when what was delivered, its subject line or its text, appears.
      const observedMemory: string[] = [];
      const unknownMemory: string[] = [];
      for (const { itemId, contentHash, form } of entry.memory ?? []) {
        const current = input.currentMemory?.get(itemId);
        const text =
          current?.contentHash === contentHash
            ? form === "text"
              ? current.text
              : current.subjectLine
            : null;
        if (text !== null && input.contexts.some((context) => context.includes(text)))
          observedMemory.push(itemId);
        else unknownMemory.push(itemId);
      }
      return { pending: entry, observed, unknown, observedMemory, unknownMemory };
    });
}

async function observeSession(
  evidenceRoot: string,
  observation: TerminalKnowledgeObservation,
  /** Records one settled delivery; false when it was observed already and nothing was written. */
  record: (
    pending: PendingKnowledgeObservation,
    settled: {
      observed: string[];
      unknown: string[];
      observedMemory: string[];
      unknownMemory: string[];
    },
  ) => boolean,
  currentRules: ReadonlyMap<string, { contentHash: string; text: string }>,
  currentMemory: ReadonlyMap<string, { contentHash: string; subjectLine: string; text: string }>,
): Promise<number> {
  const modelContexts = knowledgeReading(observation.provider)?.modelContexts;
  if (modelContexts === undefined) return 0;
  const offset = Math.min(...observation.pending.map((entry) => entry.transcriptOffset));
  const transcript = await transcriptLines(observation.transcriptPath, offset);
  if (transcript === null) return 0;
  const settled = settleKnowledgeObservations({
    pending: observation.pending,
    transcriptSize: transcript.size,
    contexts: modelContexts(transcript.lines),
    currentRules,
    currentMemory,
  });
  let recorded = 0;
  for (const { pending, ...result } of settled) if (record(pending, result)) recorded += 1;
  if (settled.length === 0) return 0;
  // Re-read, so a delivery the session made meanwhile stays pending.
  const done = new Set(
    settled.map(({ pending }) => `${pending.turnDigest}@${pending.transcriptOffset}`),
  );
  const current = await readTerminalKnowledgeSession(
    evidenceRoot,
    observation.provider,
    observation.providerSessionId,
  );
  // What the transcript did not show leaves the delivered set, so the next delivery sends it again.
  const repaired = withoutUnobservedDeliveries(
    current,
    settled.map(({ pending, unknown, unknownMemory }) => ({ pending, unknown, unknownMemory })),
  ).session;
  if (current.observation !== undefined || repaired !== current)
    await writeTerminalKnowledgeSession(
      evidenceRoot,
      observation.provider,
      observation.providerSessionId,
      repaired.observation === undefined
        ? repaired
        : {
            ...repaired,
            observation: {
              ...repaired.observation,
              pending: repaired.observation.pending.filter(
                (entry) => !done.has(`${entry.turnDigest}@${entry.transcriptOffset}`),
              ),
            },
          },
    );
  return recorded;
}

/** Each session and turn already observed, so a delivery is recorded once. */
function observedTurns(storage: Awaited<ReturnType<typeof openKnowledgeStoreStorage>>) {
  const turns = new Set<string>();
  for (let afterSeq = 0; ;) {
    const page = storage.events.list({
      afterSeq,
      limit: 500,
      types: ["knowledge.delivery.observed"],
    });
    for (const event of page)
      turns.add(`${String(event.payload.sessionDigest)}\0${String(event.payload.turnDigest)}`);
    if (page.length < 500) return turns;
    afterSeq = page.at(-1)!.seq;
  }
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
    const observations = await listPendingKnowledgeObservations(evidenceRoot);
    if (observations.length === 0 && (await listEndedTurns(evidenceRoot)).length === 0) {
      // Nothing waits on any step, so no kept failure still holds anything back.
      await clearKnowledgeObserverFailures(evidenceRoot);
      return 0;
    }
    // One observer per checkout; another one running settles the same deliveries.
    recorded = await withKnowledgeObserver(evidenceRoot, () =>
      observeAsTheObserver(evidenceRoot, executionRoot, observations, now),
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
  observations: readonly TerminalKnowledgeObservation[],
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
    // A hook that rewrote a session's state may bring back a delivery already settled; it is
    // dropped without a second record.
    const observed = observedTurns(storage);
    const rules = await readDeliverableKnowledgeRules(storage, executionRoot);
    // Delivery shows a rule without its frontmatter; that text appears whole in what reached the
    // model, as it does inside an earlier delivery that still carried the frontmatter.
    const currentRules = new Map(
      rules.rules.map((rule) => [
        rule.ruleId,
        { contentHash: rule.contentHash, text: knowledgeRuleDeliveredText(rule.text) },
      ]),
    );
    const currentMemory = new Map(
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
    for (const observation of observations)
      recorded += await observeSession(
        evidenceRoot,
        observation,
        (pending, settled) => {
          const sessionDigest = sha256(observation.providerSessionId);
          const key = `${sessionDigest}\0${pending.turnDigest}`;
          if (observed.has(key)) return false;
          observed.add(key);
          recordKnowledgeDeliveryObservation(
            storage,
            {
              sessionDigest,
              turnDigest: pending.turnDigest,
              version: pending.version,
              observedRuleIds: settled.observed,
              unknownRuleIds: settled.unknown,
              observedMemoryIds: settled.observedMemory,
              unknownMemoryIds: settled.unknownMemory,
            },
            now,
          );
          return true;
        },
        currentRules,
        currentMemory,
      ).catch((error: unknown) => {
        sessionFailure ??= knowledgeObserverFailureCode(error);
        return 0;
      });
    if (observations.length > 0)
      await keepKnowledgeObserverStep(evidenceRoot, "session", sessionFailure, now);
    return recorded;
  } finally {
    await storage.close();
  }
}
