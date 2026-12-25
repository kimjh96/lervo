import {
  appliedInstructionsEventSchemaVersion,
  convergenceStopShownEventSchemaVersion,
} from "@lervo/event-contract";
import { validateSchema } from "@lervo/schemas";
import { carriedConvergenceStop } from "./repository-health-format.js";
import type { PreparedTerminalPromptContext } from "./terminal-prompt-context.js";

/**
 * The turn's owner-rule counts as schema 15 records them: the three fields of its instruction
 * preparation report, or nothing below schema 15 or without a report. They say how many rules
 * Lervo prepared, never that the provider applied them.
 */
export function appliedInstructionsOf(
  report: PreparedTerminalPromptContext["preparationQuality"]["instructions"],
  writableSchemaVersion: number,
): { status: string; preparedCount: number; omittedCount: number | null } | undefined {
  if (report === undefined || writableSchemaVersion < appliedInstructionsEventSchemaVersion)
    return undefined;
  return {
    status: report.status,
    preparedCount: report.preparedCount,
    omittedCount: report.omittedCount,
  };
}

export function invalidPreparedPayload(payload: Record<string, unknown>): string | null {
  const validation = validateSchema("terminalContextPreparedEventPayload", payload);
  return validation.valid
    ? null
    : validation.errors
        .map((error) => `${error.instancePath || "/"} ${error.message ?? "is invalid"}`)
        .join("; ");
}

/**
 * The fields a prepared context adds by the writer's schema, and the version that carries them.
 * Schema 15: the turn's owner-rule counts; counts the screen refuses leave the field out rather
 * than lose the turn's record. Schema 27 (ADR-0852): every prepared turn says whether it carried a
 * convergence stop line, so a turn below 27 is one that could not say.
 */
export function versionedPreparedPayload(
  context: PreparedTerminalPromptContext,
  payload: Record<string, unknown>,
  writable: number,
): {
  payload: Record<string, unknown>;
  schemaVersion?:
    typeof appliedInstructionsEventSchemaVersion | typeof convergenceStopShownEventSchemaVersion;
} {
  const applied = appliedInstructionsOf(context.preparationQuality.instructions, writable);
  const counted =
    applied !== undefined &&
    invalidPreparedPayload({ ...payload, appliedInstructions: applied }) === null;
  const stopAware = writable >= convergenceStopShownEventSchemaVersion;
  const stop = stopAware
    ? carriedConvergenceStop(
        context.attention.health ?? null,
        context.attention.observedAt,
        context.additionalContext,
      )
    : null;
  const schemaVersion = stopAware
    ? convergenceStopShownEventSchemaVersion
    : counted
      ? appliedInstructionsEventSchemaVersion
      : undefined;
  return {
    payload: {
      ...payload,
      ...(counted ? { appliedInstructions: applied } : {}),
      ...(stop === null ? {} : { convergenceStopShown: stop }),
    },
    ...(schemaVersion === undefined ? {} : { schemaVersion }),
  };
}
