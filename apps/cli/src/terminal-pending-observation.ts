// The deliveries of one session whose arrival in the model's context is still to be checked
// (delivery, "Observing injection and use"): what is kept of each, how many, and how one is added.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

export interface PendingKnowledgeObservation {
  turnDigest: string;
  version: number;
  /** The transcript size when the hook answered; the delivered context is written after it. */
  transcriptOffset: number;
  /** Each loaded rule and the content hash of the text delivered. */
  rules: { ruleId: string; contentHash: string }[];
  /** Each loaded memory entry, its content hash, and whether its subject or text went (ADR-0693). */
  memory?: { itemId: string; contentHash: string; form: "subject" | "text" }[];
}

export interface TerminalKnowledgeObservation {
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  transcriptPath: string;
  pending: PendingKnowledgeObservation[];
}

/** Deliveries waiting to be observed per session; older ones are left unknown. */
const MAXIMUM_PENDING_OBSERVATIONS = 16;

/** The observation a stored session holds; one that does not read as one is left out. */
export function observationField(value: unknown): { observation?: TerminalKnowledgeObservation } {
  const observation = value as Partial<TerminalKnowledgeObservation> | null;
  if (
    typeof observation !== "object" ||
    observation === null ||
    (observation.provider !== "claude" && observation.provider !== "codex") ||
    typeof observation.providerSessionId !== "string" ||
    typeof observation.transcriptPath !== "string" ||
    !Array.isArray(observation.pending)
  )
    return {};
  const pending = observation.pending.filter(
    (entry): entry is PendingKnowledgeObservation =>
      typeof entry?.turnDigest === "string" &&
      Number.isSafeInteger(entry.version) &&
      Number.isSafeInteger(entry.transcriptOffset) &&
      Array.isArray(entry.rules) &&
      entry.rules.every(
        (rule) => typeof rule?.ruleId === "string" && typeof rule.contentHash === "string",
      ) &&
      (entry.memory === undefined ||
        (Array.isArray(entry.memory) &&
          entry.memory.every(
            (item) =>
              typeof item?.itemId === "string" &&
              typeof item.contentHash === "string" &&
              (item.form === "subject" || item.form === "text"),
          ))),
  );
  return {
    observation: {
      provider: observation.provider,
      providerSessionId: observation.providerSessionId,
      transcriptPath: observation.transcriptPath,
      pending: pending.slice(-MAXIMUM_PENDING_OBSERVATIONS),
    },
  };
}

/** Adds a delivery to observe; one that loaded no rule and no memory has nothing to observe. */
export function withPendingObservation<
  Session extends { observation?: TerminalKnowledgeObservation },
>(
  session: Session,
  input: {
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    transcriptPath: string;
    pending: PendingKnowledgeObservation;
  },
): Session {
  if (input.pending.rules.length === 0 && (input.pending.memory?.length ?? 0) === 0) return session;
  const earlier =
    session.observation?.transcriptPath === input.transcriptPath ? session.observation.pending : [];
  // The calls of one tool call share its turn digest and transcript position: one delivery.
  const last = earlier.at(-1);
  const merged =
    last !== undefined &&
    last.turnDigest === input.pending.turnDigest &&
    last.transcriptOffset === input.pending.transcriptOffset
      ? [
          ...earlier.slice(0, -1),
          {
            ...last,
            rules: [...last.rules, ...input.pending.rules],
            memory: [...(last.memory ?? []), ...(input.pending.memory ?? [])],
          },
        ]
      : [...earlier, input.pending];
  return {
    ...session,
    observation: {
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      transcriptPath: input.transcriptPath,
      pending: merged.slice(-MAXIMUM_PENDING_OBSERVATIONS),
    },
  };
}
