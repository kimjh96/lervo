import type { NodeRuntimeHealthSnapshot } from "@lervo/node-runtime";
import type { RegisterNodeFleetInstanceResult } from "@lervo/repository-registry";

import { CommandFailure } from "./command-error-output.js";
import type { NodeConfiguredExecutablesReport } from "./node-config-executable-status.js";
import type {
  NodeReadinessBaseline,
  NodeReadinessBlocker,
  NodeReadinessCarriedCondition,
} from "./node-fleet-readiness-policy.js";

/** Why readiness was not proved: the last observation's blockers and process coordinates. */
export interface NodeFleetReadinessFailure {
  baseline: NodeReadinessBaseline["status"];
  blockers: NodeReadinessBlocker[];
  lastStatus: NodeRuntimeHealthSnapshot["status"] | null;
  lastProcessId: number | null;
  observations: number;
}

/**
 * Bounded, secret-free failure details. `failedCode` names the failure that started recovery, and
 * `recovery` reports whether the prior service state was restored after that failure.
 */
export type NodeFleetApplyFailureDetails = {
  readiness?: NodeFleetReadinessFailure;
  failedCode?: string;
  recovery?: "restored" | "failed";
  recoveryFailureCode?: string;
};

export class NodeFleetApplyError extends CommandFailure {
  declare readonly details: NodeFleetApplyFailureDetails;

  constructor(
    code: string,
    message: string,
    options?: ErrorOptions & { details?: NodeFleetApplyFailureDetails },
  ) {
    super(code, message, options?.details ?? {});
    this.name = "NodeFleetApplyError";
    if (options !== undefined && "cause" in options) this.cause = options.cause;
  }
}

export function failNodeFleetApply(
  code: string,
  message: string,
  cause?: unknown,
  details?: NodeFleetApplyFailureDetails,
): never {
  throw new NodeFleetApplyError(code, message, {
    ...(cause === undefined ? {} : { cause }),
    ...(details === undefined ? {} : { details }),
  });
}

function failureCode(error: unknown): string {
  return error !== null &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : "node_fleet_apply_failed";
}

/**
 * Compensates a failed operation without losing why it failed. A failed compensation becomes
 * `node_fleet_recovery_failed` that still names the original failure code, its message, and its
 * readiness blockers; a successful one marks the original failure as `restored`.
 */
export async function recoverNodeFleetFailure(
  failure: unknown,
  compensate: () => Promise<void>,
  operation: string,
): Promise<void> {
  const original = failure instanceof NodeFleetApplyError ? failure : null;
  if (original?.details.recovery !== undefined) return;
  try {
    await compensate();
  } catch (recoveryError) {
    failNodeFleetApply(
      "node_fleet_recovery_failed",
      `${operation} failed (${failureCode(failure)}${
        original === null ? "" : `: ${original.message}`
      }) and the prior service state could not be restored (${failureCode(recoveryError)}).`,
      recoveryError,
      {
        ...original?.details,
        failedCode: failureCode(failure),
        recovery: "failed",
        recoveryFailureCode: failureCode(recoveryError),
      },
    );
  }
  if (original !== null) original.details.recovery = "restored";
}

export interface NodeFleetServiceResult {
  change: "installed" | "activated" | "upgraded" | "rolled_back" | "unchanged" | "removed";
  managerAvailable: boolean;
  installed: boolean;
  active: boolean;
  enabled: boolean | null;
  serviceIdentity: string;
}

/** The guarded configuration transition a Node service upgrade applies while it is stopped. */
export interface NodeConfigurationTransition {
  apply(): Promise<void>;
  restore(): Promise<void>;
  complete(): Promise<void>;
}

/**
 * ADR-0681: a caller-owned step that joins one service transition. The service manager calls
 * `prepareConfigurationTransition` inside the work fence; apply calls `confirm` after readiness
 * and before the registry records the result, and `beforeCompensation` before compensation
 * restarts the predecessor. `beforeCompensation` records its own failures and never throws.
 */
export interface NodeFleetTransitionParticipant {
  prepareConfigurationTransition(
    input: { config: string; configurationSource?: string; action: string },
    admission: unknown,
  ): Promise<NodeConfigurationTransition>;
  readinessLimitMs: number;
  confirm(): Promise<void>;
  beforeCompensation(): Promise<void>;
}

export interface NodeFleetApplyPorts {
  executablePath?: string;
  serviceOptions?: {
    platform?: NodeJS.Platform;
    homeDirectory?: string;
    uid?: number;
    runCommand?: (command: string, args: string[]) => Promise<{ exitCode: number | null }>;
    wait?: (durationMs: number) => Promise<void>;
  };
  wait?: (durationMs: number) => Promise<void>;
  readHealth?: (path: string) => Promise<NodeRuntimeHealthSnapshot>;
  /** Whether the process that wrote a snapshot still runs on this host; replaced only in tests. */
  processRunning?: (processId: number, startedAt: string) => Promise<boolean>;
}

export interface NodeFleetApplyReceipt {
  schemaVersion: 1;
  operation: "repository_node_onboarding";
  planId: string;
  service: NodeFleetServiceResult;
  readiness: {
    /** `offline_ready` appears only in receipts written before ADR-0694 retired the Hub. */
    status: "ready" | "offline_ready";
    observations: 3;
    processId: number;
    startedAt: string;
    sync: "ready" | "unavailable:hub_unavailable";
    /** `disabled` since ADR-0694; `unavailable:hub_unavailable` only in older receipts. */
    workstreamReplication: "ready" | "disabled" | "unavailable:hub_unavailable";
    workspaceCoordination: "ready" | "disabled" | `unavailable:${string}`;
    remoteControl: "ready" | "disabled" | `unavailable:${string}`;
    conversation: string;
    supervision: string;
    /** Whether a predecessor snapshot was available to carry unchanged conditions from. */
    baseline: NodeReadinessBaseline["status"];
    /** Pre-existing non-delivery conditions the replacement kept unchanged; never hidden. */
    carriedConditions: NodeReadinessCarriedCondition[];
    /**
     * ADR-0475: conditions a first replacement settled where the predecessor had given no
     * evidence, which the restored predecessor then settled identically before this replacement.
     */
    witnessedConditions?: Array<{ component: string; state: string }>;
  };
  registry: RegisterNodeFleetInstanceResult;
  /**
   * ADR-0579: wall milliseconds of the onboarding's consecutive parts: preparation up to the
   * service operation, the service operation with its fences, stop, and start, readiness, and
   * registration with the runtime pointer. Absent from receipts of earlier CLIs.
   */
  timing?: NodeFleetApplyTiming;
}

export interface NodeFleetApplyTiming {
  preparationMs: number;
  serviceMs: number;
  readinessMs: number;
  completionMs: number;
}

export interface NodeFleetStatusReport {
  schemaVersion: 1;
  status: "ready" | "degraded";
  instances: Array<{
    projectId: string;
    serviceInstanceId: string;
    repositoryRoot: string;
    destinationId: string;
    runtimeVersion: string;
    service: {
      managerAvailable: boolean;
      installed: boolean;
      active: boolean;
      enabled: boolean | null;
    };
    runtime: {
      status: "ready" | "starting" | "degraded" | "stopping" | "unavailable" | "stale";
      sync: string;
      workstreamReplication: string;
      workspaceCoordination: string;
      remoteControl: string;
      conversation: string;
      supervision: string;
      updatedAt: string | null;
    };
    recoveryAction: "none" | "reapply_exact_plan" | "inspect_runtime_failure" | "wait_for_runtime";
    /** ADR-0488: configured executables a restart would need, observed now. */
    configuredExecutables: NodeConfiguredExecutablesReport;
  }>;
}
