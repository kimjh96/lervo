// ADR-0669: turn evidence around a prompt the launcher answered from the cached base. Its Stop
// records the turn as `terminal.turn.cached_base_observed`, and the session's interrupted turn
// before it ends at that prompt with its change unobserved, whichever same-session hook comes
// first. Nothing here runs Git or takes a snapshot, so a Stop pays one store transaction.
import { unobservedTurnEventSchemaVersion, writerEventSchemaVersion } from "@lervo/event-contract";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { readCachedBaseTurn, type CachedBaseTurn } from "./terminal-cached-base-turn.js";
import { codedFailureMessage } from "./terminal-coded-message.js";
import { TERMINAL_OBSERVATION_POLICY_VERSION } from "./terminal-event-coordinates.js";
import type { UnmanagedTerminalCoordinates } from "./terminal-hook-contract.js";
import {
  removeOpenTerminalTurn,
  sessionOpenTerminalTurn,
  type OpenTerminalTurn,
} from "./terminal-open-turns.js";
import { findLatestPreparedContext } from "./terminal-prepared-context-query.js";
import { openTurnSettlesHere } from "./terminal-turn-settlement.js";
import { markedTurnKnowledgeLink } from "./terminal-turn-knowledge-link.js";
import { appendUnobservedTerminalTurnEnd } from "./terminal-unobserved-turn-end.js";

type TurnStorage = Pick<
  ProjectStorage,
  "events" | "manifest" | "writableEventSchemaVersion" | "close"
>;

/**
 * The cached-base turn's event: one per delivery, so a retried Stop, or a served Stop followed by
 * an in-process one, records once.
 */
export function cachedBaseTurnEventId(
  providerSessionDigest: string,
  deliveredAtMs: number,
  contentDigest: string,
): string {
  const digest = sha256(
    `cached-base-turn:${providerSessionDigest}:${deliveredAtMs}:${contentDigest}`,
  );
  return `evt_${digest.slice("sha256:".length, "sha256:".length + 32)}`;
}

/**
 * When the interrupted turn ended: the cached-base prompt's delivery, not the hook that records
 * it, so the Stop and the next prepared prompt or session start record the same turn alike.
 */
function cachedPromptEndedAt(turn: CachedBaseTurn): string {
  return new Date(turn.deliveredAtMs).toISOString();
}

/** Whether the cached-base prompt ended the open turn `marker` names. */
function endedAtCachedPrompt(
  marker: OpenTerminalTurn | null,
  turn: CachedBaseTurn,
  provider: TerminalIntegrationProvider,
  executionRoot: string,
): marker is OpenTerminalTurn {
  return (
    marker !== null &&
    Date.parse(marker.openedAt) < turn.deliveredAtMs &&
    openTurnSettlesHere(marker, provider, executionRoot)
  );
}

/** What a Stop says when it could not record the turn below: only its error output can. */
export function cachedBaseTurnNotRecorded(error: unknown): string {
  return codedFailureMessage(
    "cached_base_turn_not_recorded",
    [],
    "Lervo could not record the turn this Stop ended, whose prompt had no prepared context",
    error,
  );
}

/**
 * At a Stop that found no prepared context for its turn: when the session's latest prompt was
 * answered from the cached base after its latest prepared context, records that turn and settles
 * the session's interrupted turn before it. Below writer schema 17, or for an older launcher's
 * empty turn file, the cached-base turn itself records nothing.
 */
export async function recordCachedBaseTurnAtStop(input: {
  root: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  coordinates: UnmanagedTerminalCoordinates;
  providerSessionId: string;
  occurredAt: string;
  cachedBaseDirectory?: string;
  openStorage?: (root: string) => Promise<TurnStorage>;
}): Promise<{ recorded: boolean; settled: boolean }> {
  const nothing = { recorded: false, settled: false };
  const turn = await readCachedBaseTurn(input.providerSessionId, input.cachedBaseDirectory);
  if (turn === null) return nothing;
  const now = new Date(input.occurredAt);
  const digest = input.coordinates.providerSessionDigest;
  const marker = await sessionOpenTerminalTurn(input.root, digest, now);
  const storage = await (input.openStorage ?? openProjectStorage)(input.root);
  try {
    if (
      writerEventSchemaVersion(storage.writableEventSchemaVersion) <
      unobservedTurnEventSchemaVersion
    )
      return nothing;
    const latest = findLatestPreparedContext(
      storage.events,
      { ...input.coordinates, providerTurnDigest: null },
      input.provider,
    );
    if (latest !== null && Date.parse(latest.occurredAt) >= turn.deliveredAtMs) return nothing;
    const ended = endedAtCachedPrompt(marker, turn, input.provider, input.executionRoot);
    const result = storage.events.transact((transaction) => {
      let recorded = false;
      if (turn.delivery !== null) {
        const eventId = cachedBaseTurnEventId(
          digest,
          turn.deliveredAtMs,
          turn.delivery.contentDigest,
        );
        if (storage.events.get(eventId) === null) {
          transaction.append({
            eventId,
            projectId: storage.manifest.projectId,
            runId: input.coordinates.runId,
            sessionId: input.coordinates.sessionId,
            type: "terminal.turn.cached_base_observed",
            occurredAt: input.occurredAt,
            actor: { kind: "provider", provider: input.provider },
            schemaVersion: unobservedTurnEventSchemaVersion,
            policyVersion: TERMINAL_OBSERVATION_POLICY_VERSION,
            payload: {
              observationId: `tobs_${sha256(eventId).slice("sha256:".length, "sha256:".length + 32)}`,
              providerSessionDigest: digest,
              contextStatus: "cached_base_delivered",
              baseDeliveryReason: turn.delivery.reason,
              baseContentDigest: turn.delivery.contentDigest,
              basePreparedAt: new Date(
                turn.deliveredAtMs - turn.delivery.ageMilliseconds,
              ).toISOString(),
              baseDeliveredAt: new Date(turn.deliveredAtMs).toISOString(),
              providerInjectionStatus: "unobserved",
              providerUseStatus: "unknown",
              ending: "stop_hook",
              repositoryObservation: "unobserved",
              repositoryUnobservedReason: "no_prepared_snapshot",
            },
          });
          recorded = true;
        }
      }
      const settled =
        ended &&
        appendUnobservedTerminalTurnEnd(storage, transaction, {
          provider: input.provider,
          providerSessionDigest: digest,
          contextEventId: marker.contextEventId,
          end: { ending: "next_prompt", reason: "cached_base_boundary" },
          knowledgeLink: markedTurnKnowledgeLink(marker),
          occurredAt: cachedPromptEndedAt(turn),
        });
      return { recorded, settled };
    });
    if (ended) await removeOpenTerminalTurn(input.root, digest, marker.contextEventId, now);
    return result;
  } finally {
    await storage.close();
  }
}

/**
 * At a prepared prompt or a session start: when a cached-base prompt of the same session came
 * after its open turn opened, that prompt ended the turn. It is recorded here, as its Stop would
 * have, instead of being requested from the settlement worker with a later snapshot. Returns
 * whether the open turn was handled, so the caller writes no settlement request for it.
 */
export async function settleOpenTurnAtCachedPrompt(input: {
  root: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  providerSessionDigest: string;
  storage: Pick<ProjectStorage, "events" | "manifest" | "writableEventSchemaVersion">;
  now: Date;
  cachedBaseDirectory?: string;
}): Promise<boolean> {
  if (
    writerEventSchemaVersion(input.storage.writableEventSchemaVersion) <
    unobservedTurnEventSchemaVersion
  )
    return false;
  const marker = await sessionOpenTerminalTurn(input.root, input.providerSessionDigest, input.now);
  if (marker === null) return false;
  const turn = await readCachedBaseTurn(input.providerSessionId, input.cachedBaseDirectory);
  if (turn === null || !endedAtCachedPrompt(marker, turn, input.provider, input.executionRoot))
    return false;
  input.storage.events.transact((transaction) =>
    appendUnobservedTerminalTurnEnd(input.storage, transaction, {
      provider: input.provider,
      providerSessionDigest: input.providerSessionDigest,
      contextEventId: marker.contextEventId,
      end: { ending: "next_prompt", reason: "cached_base_boundary" },
      knowledgeLink: markedTurnKnowledgeLink(marker),
      occurredAt: cachedPromptEndedAt(turn),
    }),
  );
  await removeOpenTerminalTurn(
    input.root,
    input.providerSessionDigest,
    marker.contextEventId,
    input.now,
  );
  return true;
}
