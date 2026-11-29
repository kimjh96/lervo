import { lstatSync } from "node:fs";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";

import {
  createNodeCliConfigurationTransition,
  NodeCliConfigurationTransitionError,
  // @ts-expect-error The repository service script intentionally remains plain ESM.
} from "../../../scripts/distribution/lib/node-cli-configuration-transition.mjs";

import {
  failNodeFleetApply,
  type NodeConfigurationTransition,
  type NodeFleetTransitionParticipant,
} from "./node-fleet-apply-contract.js";
import {
  copyCarriedFiles,
  drainEventWriters,
  missingCarriedReferences,
  readEventHead,
  stageCasObjects,
  stagingDirectory,
  verifyCarriedStore,
  type EventHead,
} from "./node-history-move-copy.js";
import {
  quarantineTargetStore,
  removeStoreMoveMarker,
  restoreQuarantinedEntries,
  setCarriedEntriesAside,
  writeMovedMarker,
  writeMovingMarker,
  type TargetQuarantine,
} from "./node-history-move-layout.js";
import {
  scanStaleEventWriters,
  staleWriterRefusal,
  type ScanStaleEventWriters,
} from "./node-history-move-writer-scan.js";

/** Fixed, path-free failure meanings of the carry; each one rolls the whole move back. */
const CARRY_FAILURES = {
  node_history_move_copy_failed: "The event history could not be copied into the new checkout.",
  node_history_move_head_mismatch:
    "The copied event history does not end at the old checkout's head.",
  node_history_move_integrity_failed: "The copied event history failed its integrity check.",
  node_history_move_cas_incomplete:
    "The new checkout lacks stored artifacts that the copied event history names.",
  node_history_move_source_drifted:
    "The old checkout's event history changed while the move held it, so the move was undone.",
  node_history_move_stale_writer_running:
    "A Lervo process that ignores the history-move marker was running, so the move was undone.",
  node_history_move_writers_unreadable:
    "The host's process table could not be read inside the move, so the move was undone.",
} as const;
type CarryFailure = keyof typeof CARRY_FAILURES;

class CarryError extends Error {
  constructor(
    readonly code: CarryFailure,
    cause?: unknown,
    message: string = CARRY_FAILURES[code],
  ) {
    super(message, { cause });
  }
}

/** The copy and its completeness check, replaceable to observe or fail the carry in tests. */
export interface NodeHistoryMoveCarryPorts {
  copyCarriedFiles: typeof copyCarriedFiles;
  missingCarriedReferences: typeof missingCarriedReferences;
  scanWriters: ScanStaleEventWriters;
}

export interface NodeHistoryMoveTimings {
  /** Source marked until the target accepted writes again: no checkout of the project could write. */
  refusedWindowMs: number | null;
  /** Source marked until the move ended, as moved or rolled back. */
  holdMs: number | null;
}

/**
 * ADR-0681: one carry of a Node's event history from `sourceRoot` to `targetRoot`. Its steps run
 * inside the ADR-0489 service transition, while the old Node is frozen, drained, and stopped.
 * Every step records what it changed, so `rollback` undoes exactly that, once.
 */
export class NodeHistoryMove {
  private sourceMarked = false;
  private targetMarked = false;
  private quarantine: TargetQuarantine | null = null;
  private carriedHead: EventHead | null = null;
  private sourceHead: EventHead | null = null;
  private targetRestored = false;
  private markedAt: number | null = null;
  private targetReleasedAt: number | null = null;
  private endedAt: number | null = null;
  /** A rollback step that failed while the service transition could not wait for it. */
  rollbackFailure: unknown = undefined;

  constructor(
    readonly input: {
      moveId: string;
      projectId: string;
      sourceRoot: string;
      targetRoot: string;
      now?: () => Date;
      clock?: () => number;
      carry?: Partial<NodeHistoryMoveCarryPorts>;
    },
  ) {}

  private now(): Date {
    return this.input.now?.() ?? new Date();
  }

  private clock(): number {
    return this.input.clock?.() ?? performance.now();
  }

  /** Step 2, outside the freeze: the target's own objects and the source's, staged together. */
  async stageCas() {
    const staged = resolve(stagingDirectory(this.input.targetRoot), "cas");
    const target = await stageCasObjects(resolveProjectPaths(this.input.targetRoot).cas, staged);
    const source = await stageCasObjects(resolveProjectPaths(this.input.sourceRoot).cas, staged);
    return { target, source };
  }

  /** Steps 4 to 7. Afterwards the target holds a verified copy and accepts writes again. */
  async carry(): Promise<EventHead | null> {
    const { sourceRoot, targetRoot, moveId } = this.input;
    this.markedAt = this.clock();
    await writeMovingMarker(sourceRoot, "source", moveId, this.now());
    this.sourceMarked = true;
    await writeMovingMarker(targetRoot, "target", moveId, this.now());
    this.targetMarked = true;
    const sourceDatabase = resolveProjectPaths(sourceRoot).eventDatabase;
    const targetDatabase = resolveProjectPaths(targetRoot).eventDatabase;
    try {
      drainEventWriters(sourceDatabase);
      drainEventWriters(targetDatabase);
    } catch (error) {
      throw new CarryError("node_history_move_copy_failed", error);
    }
    await this.refuseStaleWriters();
    try {
      this.sourceHead = readEventHead(sourceDatabase);
      this.quarantine = await quarantineTargetStore(targetRoot, moveId, this.now());
      await stageCasObjects(
        resolveProjectPaths(sourceRoot).cas,
        resolve(stagingDirectory(targetRoot), "cas"),
      );
      await (this.input.carry?.copyCarriedFiles ?? copyCarriedFiles)(sourceRoot, targetRoot);
    } catch (error) {
      throw new CarryError("node_history_move_copy_failed", error);
    }
    await this.verify();
    // The replacement Node syncs and replicates into this store while readiness is observed, so
    // the target accepts writes from here; the source stays held until the move ends.
    await removeStoreMoveMarker(targetRoot);
    this.targetMarked = false;
    this.targetReleasedAt = this.clock();
    return this.carriedHead;
  }

  /**
   * ADR-0680: plan checked the host before the freeze. Inside it the old Node is stopped, so
   * nothing is excluded, and a writer that started since, or outlived its Node, is caught.
   */
  private async refuseStaleWriters(): Promise<void> {
    const scan = this.input.carry?.scanWriters ?? scanStaleEventWriters;
    const refusal = staleWriterRefusal(
      await scan({ roots: [this.input.sourceRoot, this.input.targetRoot] }),
    );
    if (refusal !== null)
      throw new CarryError(refusal.code as CarryFailure, undefined, refusal.message);
  }

  private async verify(): Promise<void> {
    let head: EventHead | null;
    try {
      head = await verifyCarriedStore(this.input.targetRoot, this.input.projectId);
    } catch (error) {
      throw new CarryError("node_history_move_integrity_failed", error);
    }
    if (head?.seq !== this.sourceHead?.seq || head?.eventHash !== this.sourceHead?.eventHash)
      throw new CarryError("node_history_move_head_mismatch");
    this.carriedHead = head;
    const missing = this.input.carry?.missingCarriedReferences ?? missingCarriedReferences;
    if ((await missing(this.input.sourceRoot, this.input.targetRoot)) > 0)
      throw new CarryError("node_history_move_cas_incomplete");
  }

  /** Step 10: a writer that ignores the marker, such as an older CLI, makes the copy stale. */
  async confirmSourceUnchanged(): Promise<void> {
    const head = readEventHead(resolveProjectPaths(this.input.sourceRoot).eventDatabase);
    if (head?.seq !== this.sourceHead?.seq || head?.eventHash !== this.sourceHead?.eventHash)
      failNodeFleetApply(
        "node_history_move_source_drifted",
        CARRY_FAILURES.node_history_move_source_drifted,
      );
  }

  /** Step 11: the source keeps its records and refuses new ones; the move is final. */
  async finish(toRoot: string): Promise<void> {
    await writeMovedMarker(this.input.sourceRoot, {
      schemaVersion: 1,
      state: "moved",
      moveId: this.input.moveId,
      movedAt: this.now().toISOString(),
      toRoot,
      head: this.sourceHead ?? { seq: 0, eventHash: "" },
    });
    this.sourceMarked = false;
    this.endedAt = this.clock();
    await rm(stagingDirectory(this.input.targetRoot), { recursive: true, force: true });
  }

  /** Lets the source accept writes again, before its Node is restarted there. */
  async releaseSource(): Promise<void> {
    if (!this.sourceMarked) return;
    await removeStoreMoveMarker(this.input.sourceRoot);
    this.sourceMarked = false;
    this.endedAt ??= this.clock();
  }

  /**
   * Returns the target to the store it had. The copy is deleted when it gained no record since
   * the carry; otherwise it is kept beside the quarantined store, so no record is ever lost.
   */
  async restoreTarget(): Promise<void> {
    if (this.targetRestored) return;
    const { targetRoot } = this.input;
    if (this.quarantine !== null) {
      // The copy is compared with the head it was taken at; a copy that never landed holds nothing.
      const database = resolveProjectPaths(targetRoot).eventDatabase;
      const landed = lstatSync(database, { throwIfNoEntry: false }) !== undefined;
      const head = landed
        ? await Promise.resolve()
            .then(() => readEventHead(database))
            .catch(() => undefined)
        : null;
      const unchanged =
        !landed ||
        (head !== undefined &&
          head?.seq === this.sourceHead?.seq &&
          head?.eventHash === this.sourceHead?.eventHash);
      await setCarriedEntriesAside(targetRoot, this.quarantine, unchanged ? "delete" : "keep");
      await restoreQuarantinedEntries(targetRoot, this.quarantine);
      // Its store is back in place; only a kept copy gives the directory a reason to stay.
      if (unchanged) await rm(this.quarantine.directory, { recursive: true, force: true });
    } else
      // Nothing was quarantined, so the target's store is still its own: only staging goes.
      await rm(stagingDirectory(targetRoot), { recursive: true, force: true });
    if (this.targetMarked) await removeStoreMoveMarker(targetRoot);
    this.targetMarked = false;
    this.targetRestored = true;
  }

  async rollback(): Promise<void> {
    await this.restoreTarget();
    await this.releaseSource();
  }

  timings(): NodeHistoryMoveTimings {
    return {
      refusedWindowMs:
        this.markedAt === null || this.targetReleasedAt === null
          ? null
          : Math.round(this.targetReleasedAt - this.markedAt),
      holdMs:
        this.markedAt === null || this.endedAt === null
          ? null
          : Math.round(this.endedAt - this.markedAt),
    };
  }

  /** Joins the Node service upgrade: carry before the configuration moves, undo after restore. */
  participant(readinessLimitMs: number): NodeFleetTransitionParticipant {
    return {
      readinessLimitMs,
      prepareConfigurationTransition: async (input, admission) => {
        const inner = (await createNodeCliConfigurationTransition(
          input,
          admission,
        )) as NodeConfigurationTransition;
        return {
          apply: async () => {
            try {
              await this.carry();
            } catch (error) {
              throw await this.refusal(error);
            }
            try {
              await inner.apply();
            } catch (error) {
              await this.rollback().catch((rollbackError: unknown) => {
                this.rollbackFailure = rollbackError;
              });
              throw error;
            }
          },
          restore: async () => {
            try {
              await inner.restore();
            } finally {
              await this.rollback().catch((rollbackError: unknown) => {
                this.rollbackFailure = rollbackError;
              });
            }
          },
          complete: () => inner.complete(),
        };
      },
      confirm: () => this.confirmSourceUnchanged(),
      // The predecessor restarts at the source, which must accept its writes again.
      beforeCompensation: () =>
        this.releaseSource().catch((error: unknown) => {
          this.rollbackFailure = error;
        }),
    };
  }

  /** A carry refusal after a complete rollback lets the service restart the old Node unchanged. */
  private async refusal(error: unknown): Promise<Error> {
    const code = error instanceof CarryError ? error.code : "node_history_move_copy_failed";
    try {
      await this.rollback();
    } catch (rollbackError) {
      return new NodeCliConfigurationTransitionError(
        new AggregateError([error, rollbackError]),
        "node_history_move_rollback_failed",
        "The history move failed and could not be undone; run `lervo repository node move-history restore` in both checkouts.",
      ) as Error;
    }
    return Object.assign(
      new NodeCliConfigurationTransitionError(
        error,
        code,
        error instanceof CarryError ? error.message : CARRY_FAILURES[code],
      ) as Error,
      { predecessorUnchanged: true },
    );
  }
}
