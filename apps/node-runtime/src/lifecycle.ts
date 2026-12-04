import type { NodeSupervisionService } from "./supervision-startup.js";
import type { OperationDrain } from "./operation-drain.js";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";

import { NodeRuntimeError } from "./errors.js";
import type { NodeRuntimeHealthPublisher } from "./health.js";

export interface NodeRuntimeCloseResult {
  status: "stopped" | "failed";
  failureCode?: "local_loop_failed" | "supervision_runtime_failed";
}

export interface NodeRuntimeDeployment {
  readonly closed: Promise<NodeRuntimeCloseResult>;
  start(): Promise<void>;
  /**
   * SIGHUP. ADR-0694 retired the Hub token and the remote-command trust this reloaded, so there is
   * nothing left to reload; the handler stays so a service reload never terminates the Node.
   */
  reloadRuntimeMaterials(): Promise<void>;
  close(): Promise<NodeRuntimeCloseResult>;
}

class DefaultNodeRuntimeDeployment implements NodeRuntimeDeployment {
  readonly closed: Promise<NodeRuntimeCloseResult>;
  private readonly abort = new AbortController();
  private started = false;
  private loop: Promise<void> | null = null;
  private closePromise: Promise<NodeRuntimeCloseResult> | null = null;
  private failureCode: NodeRuntimeCloseResult["failureCode"];
  private resolveClosed!: (result: NodeRuntimeCloseResult) => void;
  private rejectClosed!: (error: unknown) => void;

  constructor(
    private readonly store: SQLiteEventStore,
    private readonly runLoop: (signal: AbortSignal) => Promise<void>,
    private readonly health: Pick<NodeRuntimeHealthPublisher, "stopping"> | null,
    private readonly supervision: NodeSupervisionService | null,
    private readonly operationDrain: OperationDrain | null,
    private readonly closeOperationAdmission: (() => void) | null,
  ) {
    this.closed = new Promise<NodeRuntimeCloseResult>((resolve, reject) => {
      this.resolveClosed = resolve;
      this.rejectClosed = reject;
    });
  }

  async start(): Promise<void> {
    if (this.started || this.closePromise !== null) {
      throw new NodeRuntimeError("startup_failed", "The Node runtime can be started only once.");
    }
    this.started = true;
    if (this.supervision !== null) {
      this.supervision.start();
      void this.supervision.failed.then(() => {
        this.failureCode ??= "supervision_runtime_failed";
        void this.close();
      });
    }
    this.loop = Promise.resolve().then(() => this.runLoop(this.abort.signal));
    void this.loop.catch(() => {
      this.failureCode ??= "local_loop_failed";
      void this.close();
    });
  }

  close(): Promise<NodeRuntimeCloseResult> {
    if (this.closePromise === null) {
      this.operationDrain?.stop();
      this.abort.abort();
      this.closePromise =
        this.health
          ?.stopping()
          .catch(() => undefined)
          .then(() => this.finish()) ?? this.finish();
      void this.closePromise.then(this.resolveClosed, this.rejectClosed);
    }
    return this.closePromise;
  }

  reloadRuntimeMaterials(): Promise<void> {
    if (this.closePromise !== null)
      return Promise.reject(
        new NodeRuntimeError(
          "runtime_material_reload_failed",
          "Cannot reload Node runtime material while the runtime is shutting down.",
        ),
      );
    return Promise.resolve();
  }

  private async finish(): Promise<NodeRuntimeCloseResult> {
    const shutdownErrors: unknown[] = [];
    try {
      if (this.loop !== null) await this.loop;
    } catch {
      this.failureCode ??= "local_loop_failed";
    }
    try {
      await this.supervision?.close();
    } catch (error) {
      shutdownErrors.push(error);
    }
    try {
      this.closeOperationAdmission?.();
    } catch (error) {
      shutdownErrors.push(error);
    }
    try {
      this.store.close();
    } catch (error) {
      shutdownErrors.push(error);
    }
    if (shutdownErrors.length > 0) {
      throw new NodeRuntimeError(
        "shutdown_failed",
        "Could not close the Node runtime repository safely.",
        { cause: new AggregateError(shutdownErrors) },
      );
    }
    return this.failureCode === undefined
      ? { status: "stopped" }
      : { status: "failed", failureCode: this.failureCode };
  }
}

export function createNodeRuntimeDeployment(
  store: SQLiteEventStore,
  runLoop: (signal: AbortSignal) => Promise<void>,
  health: Pick<NodeRuntimeHealthPublisher, "stopping"> | null = null,
  supervision: NodeSupervisionService | null = null,
  operationDrain: OperationDrain | null = null,
  closeOperationAdmission: (() => void) | null = null,
): NodeRuntimeDeployment {
  return new DefaultNodeRuntimeDeployment(
    store,
    runLoop,
    health,
    supervision,
    operationDrain,
    closeOperationAdmission,
  );
}
