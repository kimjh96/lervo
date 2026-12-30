import { writerEventSchemaVersion } from "@lervo/event-contract";
import { attributeTerminalSkills } from "./terminal-skill-attribution.js";
import type { ProjectStorage } from "@lervo/project-storage";
import type { EventEnvelope } from "@lervo/schemas";
import {
  terminalSkillEvents,
  terminalSkillEventId,
  TERMINAL_SKILL_EVENT_SCHEMA_VERSION,
} from "./terminal-skill-events.js";
import { retainPrivateTerminalSkillTurn } from "./terminal-skill-private.js";
import { installedTerminalSkillCatalogs } from "./terminal-installed-skills.js";
import {
  queuedTerminalSkillTurns,
  removeTerminalSkillTurn,
  TERMINAL_SKILL_QUEUE_MAXIMUM,
  type QueuedTerminalSkillTurn,
} from "./terminal-skill-queue.js";
import { readVerifiedTerminalTranscript } from "./terminal-skill-transcript.js";
import { transcriptSkillIdentifiers } from "./terminal-skill-transcript-adapters.js";
import { transcriptNamesSkills } from "./terminal-skill-transcript-capability.js";
import { observePracticeWork } from "./practice-observation.js";
import { refreshTerminalSkillUsage } from "./terminal-skill-usage-state.js";
import { withProcessCostScope } from "@lervo/repository-knowledge";

function matches(
  turn: QueuedTerminalSkillTurn,
  event: EventEnvelope | null,
): event is EventEnvelope {
  return (
    event !== null &&
    event.payload.providerSessionDigest === turn.providerSessionDigest &&
    event.payload.providerTurnDigest === turn.providerTurnDigest &&
    event.actor.provider === turn.provider
  );
}

/**
 * ADR-0727: the queue is drained in batches every ten minutes, so one cycle takes the whole queue,
 * up to its bound. A record the cycle could not take was due before it began, so it would wait for
 * the next change instead of the next batch.
 */
export const TERMINAL_SKILL_TURNS_PER_CYCLE = TERMINAL_SKILL_QUEUE_MAXIMUM;

/** Runs under the resident worker lock on every host, before any provider or convergence stage. */
export async function runTerminalSkillObservationCycle(input: {
  storage: ProjectStorage;
  now: Date;
  /**
   * ADR-0832: a resident cycle's signal that an upgrade waits. Each turn settles on its own, its
   * events appended and its queue entry removed, so the observation stops before the next turn
   * and leaves the rest queued for a later cycle.
   */
  signal?: AbortSignal;
  /** ADR-0982: asked before each turn; once it answers true, the rest stay queued as well. */
  shouldStop?: () => Promise<boolean>;
}): Promise<{ assessedCount: number }> {
  const { storage, now } = input;
  const root = storage.paths.repositoryRoot;
  const queue = await queuedTerminalSkillTurns(root, now);
  // Each part is a cost scope under `terminal_skills`, so a slow cycle names its part.
  const catalogs = installedTerminalSkillCatalogs(root);
  // The queued turns do not need it, so its failure ends the step only after they are assessed.
  const current = await withProcessCostScope("catalog", () =>
    catalogs.current().then(
      ({ skills }) => ({ skills }),
      (error: unknown) => ({ error }),
    ),
  );
  let assessedCount = 0;
  for (const turn of queue.slice(0, TERMINAL_SKILL_TURNS_PER_CYCLE)) {
    if (input.signal?.aborted === true || (await input.shouldStop?.()) === true) break;
    const assessedId = terminalSkillEventId(turn.contextEventId, "assessed");
    if (storage.events.get(assessedId) !== null) {
      await removeTerminalSkillTurn(root, turn.contextEventId);
      continue;
    }
    const parent = storage.events.get(turn.turnEventId);
    const context = storage.events.get(turn.contextEventId);
    if (
      !matches(turn, parent) ||
      parent.type !== "terminal.turn.observed" ||
      parent.payload.contextEventId !== turn.contextEventId ||
      !matches(turn, context) ||
      context.type !== "terminal.context.prepared"
    ) {
      await removeTerminalSkillTurn(root, turn.contextEventId);
      continue;
    }
    const catalog =
      turn.repositoryRevision === null
        ? null
        : await withProcessCostScope("catalog", () =>
            catalogs.at(turn.repositoryRevision!).catch(() => null),
          );
    const transcript = await withProcessCostScope("transcript", () =>
      readVerifiedTerminalTranscript(turn),
    );
    await withProcessCostScope("practice_observation", () =>
      observePracticeWork({ storage, turn, parent, transcript, now }),
    );
    const assessment =
      catalog === null || transcriptNamesSkills(turn.provider) === false
        ? { skillTelemetry: "unknown" as const, identifiers: [] }
        : transcript.status === "observed"
          ? {
              skillTelemetry: "observed" as const,
              identifiers: transcript.entries.flatMap((entry) =>
                transcriptSkillIdentifiers(turn.provider, entry),
              ),
            }
          : { skillTelemetry: transcript.status, identifiers: [] };
    const attribution = attributeTerminalSkills({
      provider: turn.provider,
      catalog,
      assessment,
      selectedPointers: context.payload.selectedPointers,
    });
    const events = terminalSkillEvents({
      storage,
      turn,
      parent,
      now,
      ...attribution,
    });
    if (
      writerEventSchemaVersion(storage.writableEventSchemaVersion) >=
      TERMINAL_SKILL_EVENT_SCHEMA_VERSION
    ) {
      storage.events.transact((transaction) => {
        for (const event of events) transaction.append(event);
      });
    } else {
      await retainPrivateTerminalSkillTurn(
        root,
        { contextEventId: turn.contextEventId, observedAt: parent.occurredAt, events },
        now,
      );
    }
    await removeTerminalSkillTurn(root, turn.contextEventId);
    assessedCount++;
  }
  // Turns retained privately append no event, so they rebuild the projection explicitly.
  if ("error" in current) throw current.error;
  await withProcessCostScope("usage_refresh", () =>
    refreshTerminalSkillUsage(storage, current.skills, now, { force: assessedCount > 0 }),
  );
  return { assessedCount };
}
