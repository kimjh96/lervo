import { randomUUID } from "node:crypto";

import {
  ExecutionStageRecorder,
  executionEnvironmentProfileBytes,
  executionEnvironmentProfileHash,
  type ExecutionColdState,
  type ExecutionStageId,
  type ExecutionStageOutcome,
} from "@lervo/execution-contract";
import type {
  ExecutionEnvironmentProfile,
  ExecutionStagesObservedEventPayload,
} from "@lervo/schemas";

import type { TerminalWorkName } from "./terminal-abandoned-work.js";
import type { TerminalHookDelivery } from "./terminal-hook-delivery.js";
import { terminalStageCatalog } from "./terminal-stage-catalog.js";

export interface TerminalStageObservationPort {
  readonly deadlineMs?: number;
  readonly observationDeadlineMs?: number;
  settle?(): Promise<void>;
  /**
   * Receives each stage's own work as it starts. A stage's deadline settles its measurement, not
   * its work, so a long-lived caller can wait for the work before it reuses its process. `name`
   * says what the work is, should the caller exit for it.
   */
  trackWork?(work: Promise<unknown>, name: TerminalWorkName): void;
  /** How the hook's answer reached the provider, recorded from writer schema 13. */
  delivery?(): TerminalHookDelivery | undefined;
  /**
   * Records whether a stage's own work started on a cold or a warm cache, as the work observed it,
   * in place of the profile's `cacheState`.
   */
  coldState?(stageId: ExecutionStageId, coldState: ExecutionColdState): void;
  measure<T>(stageId: ExecutionStageId, operation: () => Promise<T>): Promise<T>;
  measureChild<T>(
    stageId: ExecutionStageId,
    parentStageId: ExecutionStageId,
    operation: () => Promise<T>,
  ): Promise<T>;
  finalize(
    terminalObservationId: string,
    terminalHook: "UserPromptSubmit" | "Stop" | undefined,
    outcome: ExecutionStageOutcome,
  ): TerminalStageObservationResult | null;
}

export interface TerminalStageObservationResult {
  profileBytes: Uint8Array;
  profileHash: string;
  payload: ExecutionStagesObservedEventPayload;
}

export interface CreateTerminalStageObservation {
  (lervoBuildDigest: string): TerminalStageObservationPort;
}

export class TerminalStageObservation implements TerminalStageObservationPort {
  private readonly profile: ExecutionEnvironmentProfile;
  private readonly recorder: ExecutionStageRecorder;
  private readonly total: ReturnType<ExecutionStageRecorder["begin"]>;
  private finalized: TerminalStageObservationResult | undefined;

  constructor(lervoBuildDigest: string, declaredProfile?: ExecutionEnvironmentProfile) {
    this.profile =
      declaredProfile === undefined
        ? {
            kind: "execution_environment_profile",
            schemaVersion: 1,
            profileSource: "runtime_derived",
            lervoBuildDigest,
            adapterId: null,
            adapterVersion: null,
            provider: null,
            operatingSystem: process.platform,
            architecture: process.arch,
            nodeVersion: process.version,
            repositoryProfile: "custom",
            repositoryDocumentCount: null,
            repositoryByteCount: null,
            cacheState: "unknown",
            concurrency: 1,
          }
        : structuredClone(declaredProfile);
    if (this.profile.lervoBuildDigest !== lervoBuildDigest) {
      throw new TypeError("The declared terminal profile does not match the runtime build.");
    }
    this.recorder = new ExecutionStageRecorder({
      clock: process.hrtime.bigint,
      coldState: this.profile.cacheState,
    });
    this.total = this.recorder.begin("total", null);
  }

  measure<T>(stageId: ExecutionStageId, operation: () => Promise<T>): Promise<T> {
    return this.recorder.measure(stageId, "total", operation);
  }

  coldState(stageId: ExecutionStageId, coldState: ExecutionColdState): void {
    if (this.finalized === undefined) this.recorder.observeColdState(stageId, coldState);
  }

  measureChild<T>(
    stageId: ExecutionStageId,
    parentStageId: ExecutionStageId,
    operation: () => Promise<T>,
  ): Promise<T> {
    return this.recorder.measure(stageId, parentStageId, operation);
  }

  finalize(
    terminalObservationId: string,
    terminalHook: "UserPromptSubmit" | "Stop" | undefined,
    outcome: ExecutionStageOutcome,
  ): TerminalStageObservationResult {
    if (this.finalized !== undefined) {
      const result = structuredClone(this.finalized);
      if (outcome === "failed") {
        for (const stage of result.payload.stages)
          if (stage.stageId === "total") stage.outcome = "failed";
      }
      return result;
    }
    this.recorder.finish(this.total, outcome);
    const profileBytes = executionEnvironmentProfileBytes(this.profile);
    const profileHash = executionEnvironmentProfileHash(this.profile);
    const stages = this.recorder.snapshot();
    const result: TerminalStageObservationResult = {
      profileBytes,
      profileHash,
      payload: {
        executionMode: "unmanaged_terminal",
        workId: null,
        terminalObservationId,
        ...(terminalHook === undefined ? {} : { terminalHook }),
        observationSetId: `stgobs_${randomUUID().replaceAll("-", "").slice(0, 24)}`,
        stageCatalogVersion: terminalStageCatalog(stages),
        environmentProfileDigest: profileHash,
        repositoryProfile: this.profile.repositoryProfile,
        stages,
      },
    };
    this.finalized = result;
    return structuredClone(result);
  }
}

export class DisabledTerminalStageObservation implements TerminalStageObservationPort {
  measure<T>(_stageId: ExecutionStageId, operation: () => Promise<T>): Promise<T> {
    return operation();
  }

  measureChild<T>(
    _stageId: ExecutionStageId,
    _parentStageId: ExecutionStageId,
    operation: () => Promise<T>,
  ): Promise<T> {
    return operation();
  }

  finalize(): null {
    return null;
  }
}

export const createTerminalStageObservation: CreateTerminalStageObservation = (buildDigest) =>
  new TerminalStageObservation(buildDigest);
