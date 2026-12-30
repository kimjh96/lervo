import type {
  DocumentFreshnessFindingV1,
  DocumentFreshnessObservation,
  DocumentFreshnessPolicy,
  PrioritizedDocumentFreshnessFinding,
} from "@lervo/repository-knowledge";

import { givenUpFreshnessQuestions } from "./freshness-given-up-questions.js";
import type { FreshnessCycleState } from "./freshness-state-store.js";

type Entry = PrioritizedDocumentFreshnessFinding;

/** How long one cycle goes on asking smaller questions about one document. */
const NARROWING_MILLISECONDS = 20_000;

/**
 * ADR-1134: the smaller question that takes the place of one given up in this cycle. A document
 * that gets a new suspicion each cycle raises another whole question each time, so a smaller one
 * that waited for the next observation would never be asked.
 */
export function narrowerFreshnessQuestions(input: {
  observation: Pick<DocumentFreshnessObservation, "narrower" | "findings">;
  policy: DocumentFreshnessPolicy;
  now(): Date;
  signal: AbortSignal;
  /** The finding with its bytes and priority, or undefined when its document is being edited. */
  prioritize(finding: DocumentFreshnessFindingV1): Promise<Entry | undefined>;
  /** Whether the question may be asked now, as admission decides for every other. */
  admits(entry: Entry): boolean;
}) {
  const startedAt = new Map<string, number>();
  const replaced = new Map<string, Entry>();
  const passed = new Set<string>();
  return {
    /**
     * The question to ask in place of `entry`, or null when nothing smaller may be asked now.
     * `recovery` already holds that `entry` was given up.
     */
    async after(
      { finding: { documentPath, findingDigest } }: Entry,
      recovery: NonNullable<FreshnessCycleState["evidenceRecovery"]>,
    ): Promise<Entry | null> {
      const at = input.now().getTime();
      const since = startedAt.get(documentPath) ?? at;
      startedAt.set(documentPath, since);
      if (input.signal.aborted || at - since >= NARROWING_MILLISECONDS) return null;
      const questions = givenUpFreshnessQuestions({ evidenceRecovery: recovery }, input.policy);
      const smaller = await input.observation.narrower?.(documentPath, questions.givenUp);
      if (smaller === undefined || smaller === null || smaller.findingDigest === findingDigest)
        return null;
      // A question given up earlier is the whole one again: nothing smaller is left.
      if (questions.givenUp(smaller) !== null) return null;
      const entry = await input.prioritize(smaller);
      if (entry === undefined) return null;
      for (const key of questions.passed) passed.add(key);
      replaced.set(documentPath, entry);
      return input.admits(entry) ? entry : null;
    },
    /** The recovery keys of the questions a smaller one replaced. */
    passed: passed as ReadonlySet<string>,
    /** `entries` as this cycle asked them. */
    asked: (entries: readonly Entry[]): Entry[] =>
      entries.map((entry) => replaced.get(entry.finding.documentPath) ?? entry),
    /** The observed findings as this cycle asked them. */
    findings: (): DocumentFreshnessFindingV1[] =>
      input.observation.findings.map(
        (finding) => replaced.get(finding.documentPath)?.finding ?? finding,
      ),
  };
}
