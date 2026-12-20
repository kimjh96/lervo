import { EventWriterActivationError, inspectEventWriterCoordinate } from "@lervo/project";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  knowledgeResidentHoldReason,
  startKnowledgeResidentHold,
  type KnowledgeResidentHoldReason,
} from "@lervo/repository-knowledge-runtime";

import { activationRetryAt } from "./knowledge-host-activation-retry.js";
import type { LocalEventWriterActivation } from "./event-writer-activation-stage.js";

// ADR-0470 admission for the host resident: whether this release can open a checkout for a
// resident, activates an outdated writer it can, and otherwise holds the checkout with a heartbeat
// that names why. The scan, the watches, and the status stay in knowledge-host-residents.ts.

type Opening =
  | { kind: "admitted"; storage: ProjectStorage }
  | { kind: "held"; reason: KnowledgeResidentHoldReason; detail: string | null };

export interface HeldResident {
  reason: KnowledgeResidentHoldReason;
  detail: string | null;
  retryAt: number;
  attempts: number;
  stop: () => Promise<void>;
}

/**
 * Pure: the closed code a failed start names, lower-cased as the host status records codes (an
 * `EACCES` becomes `eacces`), or null when the error carries none, which the status shows as
 * unknown.
 */
export function residentStartFailureCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Za-z][A-Za-z0-9_]{0,127}$/u.test(code)
    ? code.toLowerCase()
    : null;
}

/**
 * Returns the host's admission: `admit` gives an admitted storage, or null after recording a hold
 * in `held`; `fail` reports a start that failed after admission began and, unless the resident is
 * already serving, holds the checkout under the failure's code so status never lists it as served.
 */
export function hostResidentAdmission(input: {
  held: Map<string, HeldResident>;
  workerId: string;
  activate: (root: string) => Promise<LocalEventWriterActivation>;
  now: () => Date;
  onFailure: (root: string, error: unknown) => void;
}): {
  admit: (root: string) => Promise<ProjectStorage | null>;
  fail: (root: string, error: unknown, serving: boolean) => Promise<void>;
} {
  const { held, workerId, activate, now } = input;
  const hold = async (root: string, reason: KnowledgeResidentHoldReason, detail: string | null) => {
    const current = held.get(root);
    const attempts = (current?.attempts ?? 0) + 1;
    // ADR-0602: a blocker with a local signal (the writer coordinate, the runtime pointer, the
    // fleet registry, all watched) waits for it; one only another reader can clear (a Node on an
    // earlier release) is retried with backoff from the activation retry bound.
    const retryAt = activationRetryAt(detail, attempts, now().getTime());
    if (current?.reason === reason) {
      current.detail = detail;
      current.retryAt = retryAt;
      current.attempts = attempts;
      return;
    }
    // The heartbeat names its reason once, so a changed reason ends it before the next begins.
    await current?.stop();
    held.set(root, {
      reason,
      detail,
      retryAt,
      attempts,
      stop: startKnowledgeResidentHold({
        repositoryRoot: root,
        workerId,
        reason,
        onFailure: (error) => input.onFailure(root, error),
      }),
    });
  };

  /**
   * Opens the checkout for a resident, or names why this release holds it. A history a newer Lervo
   * moved on cannot be opened here and no activation by this release clears it, so it is held
   * until its coordinate changes or the host restarts on that release (pli_5ab7aaeb). Any other
   * failed open is held under its own code, so the host status never lists it as served; the
   * whole error still reaches the failure log (pli_a54803de).
   */
  const openAdmitted = async (root: string): Promise<Opening> => {
    let storage: ProjectStorage;
    try {
      storage = await openProjectStorage(root);
    } catch (error) {
      if (error instanceof EventWriterActivationError && error.code === "event_writer_schema_newer")
        return { kind: "held", reason: "event_schema_newer", detail: error.code };
      input.onFailure(root, error);
      return {
        kind: "held",
        reason: "resident_start_failed",
        detail: residentStartFailureCode(error),
      };
    }
    const reason = knowledgeResidentHoldReason(storage.writableEventSchemaVersion);
    if (reason === null) return { kind: "admitted", storage };
    await storage.close();
    return { kind: "held", reason, detail: null };
  };

  /** Opens the checkout; returns an admitted storage, or null after recording a hold. */
  const admit = async (root: string): Promise<ProjectStorage | null> => {
    const previous = held.get(root);
    // A blocker with a local signal is re-attempted on every rescan, which only a change starts.
    if (
      previous !== undefined &&
      Number.isFinite(previous.retryAt) &&
      now().getTime() < previous.retryAt
    ) {
      const coordinate = await inspectEventWriterCoordinate(root).catch(() => null);
      if (knowledgeResidentHoldReason(coordinate?.coordinate.selectedEventSchemaVersion) !== null)
        return null;
    }
    const opened = await openAdmitted(root);
    if (opened.kind === "admitted") return opened.storage;
    let blocked = opened;
    // Only a writer older than the resident is one this release can activate.
    if (blocked.reason === "event_schema_outdated") {
      const activation = await activate(root);
      if (activation.status === "held") blocked = { ...blocked, detail: activation.code };
      else {
        const activated = await openAdmitted(root);
        if (activated.kind === "admitted") return activated.storage;
        blocked = activated;
      }
    }
    await hold(root, blocked.reason, blocked.detail);
    return null;
  };

  return {
    admit,
    fail: async (root, error, serving) => {
      input.onFailure(root, error);
      if (serving) return;
      await hold(root, "resident_start_failed", residentStartFailureCode(error)).catch(
        (holdError: unknown) => input.onFailure(root, holdError),
      );
    },
  };
}
