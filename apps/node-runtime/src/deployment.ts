import { openDeploymentSupervision } from "./deployment-supervision.js";
import { startDeploymentKnowledgeLoop } from "./deployment-knowledge.js";
import { nodeReaderIdentity } from "./deployment-identity.js";
import { startSupervisionResultBranchLoop } from "./supervision-result-branch.js";
import type { NodeSupervisionService } from "./supervision-startup.js";
import { watchLocalEventChanges } from "./local-event-wakeup.js";

import { FileSystemCas } from "@lervo/cas";
import { OperationDrain } from "./operation-drain.js";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { loadProjectManifest, resolveProjectPaths } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { calculateProjectIdentityHash } from "@lervo/sync-contract";

import type { NodeRuntimeConfig } from "./config-types.js";
import { parseNodeRuntimeConfig } from "./config.js";
import { NodeRuntimeError } from "./errors.js";
import { createNodeRuntimeHealthPublisher, type NodeRuntimeHealthPublisher } from "./health.js";
import { createNodeRuntimeDeployment, type NodeRuntimeDeployment } from "./lifecycle.js";
import type { NodeRuntimeOpenPorts } from "./open-ports.js";
import { openNodeRuntimeWorkAdmission, type NodeRuntimeWorkAdmission } from "./work-admission.js";
import { createNodeRuntimeDeferredWork } from "./startup-deferred-work.js";
import { assertRepositoryRoot } from "./repository-root.js";

/** Resolves when `signal` aborts; the local loop has no work of its own between events. */
function untilAborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/**
 * Opens a repository Node: the local resident runtime of one checkout (ADR-0694). It runs the
 * knowledge resident, outcome supervision and the result-branch loop, and talks to no Hub. The
 * health file's `sync` component reports this local loop: `ready` once the knowledge loop and the
 * result loop have started and the newest event was read; `unavailable` with
 * `knowledge_loop_start_failed` or `local_loop_failed`, after which the Node exits with an error.
 */
export async function openNodeRuntime(
  config: NodeRuntimeConfig,
  ports: NodeRuntimeOpenPorts = {},
): Promise<NodeRuntimeDeployment> {
  let store: SQLiteEventStore | undefined;
  let supervision: NodeSupervisionService | null = null;
  let operationDrain = new OperationDrain();
  let workAdmission: NodeRuntimeWorkAdmission | undefined;
  let openedHealth: NodeRuntimeHealthPublisher | undefined;
  // ADR-0480: cache warm-ups wait until readiness settles, so they never delay it.
  const deferredWork = createNodeRuntimeDeferredWork();
  try {
    const validated = parseNodeRuntimeConfig(config, process.cwd());
    await assertRepositoryRoot(validated.repositoryRoot);
    const paths = resolveProjectPaths(validated.repositoryRoot);
    const manifest = await loadProjectManifest(validated.repositoryRoot);
    const preparedStorage = await openProjectStorage(validated.repositoryRoot);
    await preparedStorage.close();
    workAdmission = await openNodeRuntimeWorkAdmission({
      repositoryRoot: validated.repositoryRoot,
      ...(ports.runtimeConfigPath === undefined ? {} : { configPath: ports.runtimeConfigPath }),
      ...(ports.runtimeConfigDigest === undefined
        ? {}
        : { configDigest: ports.runtimeConfigDigest }),
    });
    operationDrain = workAdmission.drain;
    const repositoryIdentityHash = calculateProjectIdentityHash(manifest);
    const health = createNodeRuntimeHealthPublisher(
      paths.state,
      await nodeReaderIdentity({
        projectId: manifest.projectId,
        repositoryIdentityHash,
        ...(ports.nodeFleetRegistryPath === undefined
          ? {}
          : { registryPath: ports.nodeFleetRegistryPath }),
      }),
      false,
      validated.outcomeSupervision !== undefined,
      { onSettled: () => deferredWork.release() },
    );
    openedHealth = health;
    store = await SQLiteEventStore.open({
      path: paths.eventDatabase,
      projectId: manifest.projectId,
      writableEventSchemaVersion: preparedStorage.writableEventSchemaVersion ?? 1,
    });
    const artifacts = await FileSystemCas.open(paths.cas);
    await health.initialize();
    supervision = await openDeploymentSupervision({ config: validated, health });
    const opened = store;
    return createNodeRuntimeDeployment(
      opened,
      async (signal) => {
        let stopKnowledge: () => Promise<void> = async () => undefined;
        let stopResults: () => Promise<void> = async () => undefined;
        try {
          try {
            stopKnowledge = await startDeploymentKnowledgeLoop({
              ...(ports.knowledgeWorkerEntry === undefined
                ? {}
                : { workerEntry: ports.knowledgeWorkerEntry }),
              storage: {
                manifest,
                paths,
                events: opened,
                artifacts,
                writableEventSchemaVersion: preparedStorage.writableEventSchemaVersion ?? 1,
                close: async () => undefined,
              },
              store: opened,
              signal,
              ...(validated.outcomeSupervision === undefined
                ? {}
                : { supervision: validated.outcomeSupervision }),
            });
          } catch (error) {
            await health.observeLocalLoopFailure("knowledge_loop_start_failed").catch(() => {});
            throw error;
          }
          const workerWorkspace = validated.outcomeSupervision?.runtimeReadiness?.workerWorkspace;
          if (workerWorkspace !== undefined)
            stopResults = startSupervisionResultBranchLoop({
              repositoryRoot: paths.repositoryRoot,
              parentDirectory: workerWorkspace.parentDirectory,
              events: opened,
              subscribe: (notify) => watchLocalEventChanges(opened, notify),
              onPublished: (result) =>
                process.stdout.write(
                  `Lervo supervision result ${result.assignmentId} published as ${result.ref} (${result.commit}).\n`,
                ),
              onFailure: (error) =>
                process.stderr.write(
                  `Lervo supervision result publication failed: ${error instanceof Error ? error.message : "unknown error"}\n`,
                ),
            });
          try {
            opened.latest();
            await health.observeLocalLoopReady();
          } catch (error) {
            await health.observeLocalLoopFailure("local_loop_failed").catch(() => {});
            throw error;
          }
          await untilAborted(signal);
        } finally {
          await stopKnowledge();
          await stopResults();
        }
      },
      health,
      supervision,
      operationDrain,
      () => {
        deferredWork.close();
        workAdmission?.close();
      },
    );
  } catch (error) {
    operationDrain.stop();
    deferredWork.close();
    openedHealth?.close();
    const cleanupErrors: unknown[] = [];
    try {
      await supervision?.close();
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError);
    }
    try {
      workAdmission?.close();
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError);
    }
    try {
      store?.close();
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError);
    }
    if (cleanupErrors.length > 0) {
      throw new NodeRuntimeError(
        "startup_failed",
        "Could not close the repository after Node runtime startup failed.",
        {
          cause: new AggregateError([error, ...cleanupErrors]),
        },
      );
    }
    if (error instanceof NodeRuntimeError) throw error;
    throw new NodeRuntimeError("startup_failed", "Could not open the Node runtime configuration.", {
      cause: error,
    });
  }
}
