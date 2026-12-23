import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import { openProjectStorage } from "@lervo/project-storage";
import {
  inspectTerminalIntegration,
  type KnowledgeMaterializationSettlement,
} from "@lervo/repository-knowledge";

import { collectLocalKnowledgeSources } from "./knowledge-sources.js";
import { captureTerminalRepositorySnapshot } from "./terminal-repository-snapshot.js";
import { rememberLifecycleRepositorySnapshot } from "./terminal-lifecycle-snapshot.js";
import { inspectKnowledgeResidentHealth } from "@lervo/repository-knowledge-runtime";
import {
  inspectTerminalRuntimeActivation,
  readTerminalActivationReceipts,
  terminalActivationReadiness,
} from "./terminal-activation-state.js";
import type {
  PreparedTerminalTurnExpectation,
  TerminalLifecycleInspection,
} from "./terminal-hook-contract.js";
import {
  inspectTerminalRepositoryKnowledge,
  readRecordedTerminalRepositoryKnowledge,
} from "./terminal-knowledge-lifecycle-inspection.js";
import { inspectTerminalRepositoryReplicaService } from "./terminal-repository-replica-service-inspection.js";
import {
  latestTerminalTurnDeclaration,
  terminalDeliberationDeclarationMatches,
} from "./terminal-turn-observation.js";
import { inspectTerminalWorkspace } from "./terminal-workspace-lifecycle.js";
import { verifiedCurrentWorkstream } from "./workstream-services.js";

/**
 * A healthy background owner settles canonicalization and knowledge for every observed change, so
 * a direct turn then owes no synchronous declaration (the ADR-0433 activation condition). `root`
 * is the repository, never a linked worktree: only the repository's checkout runs a resident
 * (ADR-0675).
 */
export async function terminalTurnDeclarationRequired(root: string): Promise<boolean> {
  return (await inspectKnowledgeResidentHealth(root)).status !== "healthy";
}

/**
 * The checkout's knowledge lifecycle. `as_recorded` takes the last one recorded, for this revision
 * or an earlier one, and inspects completely only when none was ever recorded (ADR-0923): an
 * inspection reads the whole repository and the whole event log.
 */
async function inspectLifecycleKnowledge(
  coordinates: Omit<
    Parameters<typeof inspectTerminalRepositoryKnowledge>[0],
    "supplementalSources"
  >,
  repositoryRoot: string,
  knowledgeEvidence: "collected" | "as_recorded",
) {
  const recorded =
    knowledgeEvidence === "as_recorded"
      ? await readRecordedTerminalRepositoryKnowledge({ ...coordinates, repositoryRoot })
      : null;
  if (recorded !== null) {
    const { issues, advisories, current, recordedAt } = recorded;
    return { issues, advisories, recorded: { current, at: recordedAt } };
  }
  const inspected = await inspectTerminalRepositoryKnowledge({
    ...coordinates,
    supplementalSources: await collectLocalKnowledgeSources(coordinates.root),
  });
  return { ...inspected, recorded: null };
}

/**
 * Inspects a turn's lifecycle. `root` holds the turn's store, workstream events, and activation
 * receipts; `checkoutRoot`, a linked worktree when it differs, holds the files, branch, and
 * integration the turn worked on. `knowledgeEvidence: "as_recorded"` takes the last
 * recorded knowledge lifecycle, for this revision or an earlier one, and inspects completely only
 * when none was ever recorded (ADR-0923); a turn's gates keep the exact match.
 */
export async function inspectTerminalLifecycle(
  root: string,
  expected?: PreparedTerminalTurnExpectation,
  materialization?: KnowledgeMaterializationSettlement,
  checkoutRoot: string = root,
  /** Called once the repository is captured, after which the turn's bytes are fixed. */
  onRepositoryCaptured?: () => void,
  knowledgeEvidence: "collected" | "as_recorded" = "collected",
): Promise<TerminalLifecycleInspection> {
  // Execution-evidence sources scan the whole event log; only knowledge inspection needs them.
  const currentRepository = await captureTerminalRepositorySnapshot(checkoutRoot);
  onRepositoryCaptured?.();
  const repositoryChange = {
    beforeRevision: expected?.repositoryRevision ?? currentRepository.revision,
    afterRevision: currentRepository.revision,
    changed: expected !== undefined && expected.repositoryRevision !== currentRepository.revision,
  };
  const remember = (inspection: TerminalLifecycleInspection) =>
    rememberLifecycleRepositorySnapshot(inspection, checkoutRoot, currentRepository);
  const issues: TerminalLifecycleInspection["issues"] = [];
  let repositoryKnowledgeInspectionRequired = expected === undefined;
  let workspace: TerminalLifecycleInspection["workspace"] = null;
  if (expected?.workspaceBinding !== null && expected?.workspaceBinding !== undefined) {
    workspace = await inspectTerminalWorkspace({
      root,
      provider: expected.provider,
      providerSessionId: expected.providerSessionId,
      ...(expected.providerSessionDigest === undefined
        ? {}
        : { providerSessionDigest: expected.providerSessionDigest }),
      binding: expected.workspaceBinding,
    });
    issues.push(...workspace.issues);
    if (expected.workspaceBinding.executionKind === "worker") {
      const activation = await readTerminalActivationReceipts(root);
      const runtimeActivation = await inspectTerminalRuntimeActivation(root, activation);
      return remember({
        schemaVersion: 1,
        status: issues.length === 0 ? "current" : "action_required",
        repositoryRoot: root,
        issues,
        activation,
        runtimeActivation,
        activationReadiness: terminalActivationReadiness(runtimeActivation),
        repositoryChange,
        workspace,
      });
    }
  }
  try {
    const handoff = await lstat(resolve(checkoutRoot, "HANDOFF.md"));
    if (handoff.isFile() && !handoff.isSymbolicLink())
      issues.push({ code: "legacy_root_handoff_pending", command: "lervo migrate knowledge" });
    else
      issues.push({
        code: "legacy_root_handoff_unsafe",
        command: "review HANDOFF.md and run lervo migrate knowledge",
      });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const replicaService = await inspectTerminalRepositoryReplicaService();
  issues.push(...replicaService.issues);
  const workstreamStorage = await openProjectStorage(root);
  try {
    const current = await verifiedCurrentWorkstream(workstreamStorage, checkoutRoot);
    const checkpointRequired = expected === undefined || repositoryChange.changed;
    if (checkpointRequired && current === null) {
      issues.push({ code: "workstream_missing", command: "lervo workstream start --stdin" });
    } else if (checkpointRequired && expected !== undefined && current !== null) {
      if (expected.workstreamId !== null && current.workstreamId !== expected.workstreamId) {
        issues.push({
          code: "workstream_identity_changed",
          command: "lervo workstream current --json",
        });
      } else if (expected.revision !== null && current.revision <= expected.revision) {
        issues.push({
          code: "workstream_checkpoint_required",
          command: "lervo workstream update --stdin",
        });
      }
    }
    if (
      expected !== undefined &&
      repositoryChange.changed &&
      (await terminalTurnDeclarationRequired(root))
    ) {
      const declaration = latestTerminalTurnDeclaration(
        workstreamStorage.events,
        expected.contextEventId,
        expected.provider,
      );
      if (declaration === null) {
        issues.push({
          code: "turn_declaration_missing",
          command: `lervo terminal declare --provider ${expected.provider} --observation ${expected.observationId} --stdin`,
        });
      } else {
        const declarationRevisionCurrent =
          declaration.payload.repositoryRevision === currentRepository.revision;
        if (!declarationRevisionCurrent) {
          issues.push({
            code: "turn_declaration_stale",
            command: `lervo terminal declare --provider ${expected.provider} --observation ${expected.observationId} --stdin`,
          });
        }
        if (declaration.payload.canonicalizationDisposition === "not_applicable_read_only") {
          issues.push({
            code: "canonicalization_disposition_invalid",
            command: "review canonical repository sources and redeclare the turn",
          });
        }
        if (declaration.payload.knowledgeDisposition === "not_applicable_read_only") {
          issues.push({
            code: "knowledge_disposition_invalid",
            command: "run lervo migrate knowledge and redeclare the turn",
          });
        }
        // ADR-0561: no declaration waits for the owner. `pending_background` (and a stored
        // `pending_user_approval`) leaves lifecycle work to Lervo's background reviewer, which
        // reports it in attention; the background canonical reviewer resolves any candidate.
        const deliberationCurrent = terminalDeliberationDeclarationMatches(
          workstreamStorage.events,
          declaration.payload,
        );
        if (!deliberationCurrent) {
          issues.push({
            code: "deliberation_declaration_invalid",
            command: "complete or accurately redeclare the requested deliberation lifecycle",
          });
        }
        repositoryKnowledgeInspectionRequired =
          declarationRevisionCurrent &&
          declaration.payload.knowledgeDisposition !== "not_applicable_read_only" &&
          declaration.payload.knowledgeDisposition !== "pending_background" &&
          declaration.payload.knowledgeDisposition !== "pending_user_approval" &&
          deliberationCurrent;
      }
    }
  } catch {
    issues.push({ code: "workstream_state_invalid", command: "lervo workstream current --json" });
  } finally {
    await workstreamStorage.close();
  }
  const terminal = await inspectTerminalIntegration(checkoutRoot);
  if (terminal.status !== "current")
    issues.push({
      code:
        terminal.status === "blocked"
          ? "terminal_integration_blocked"
          : "terminal_integration_stale",
      command: "lervo migrate knowledge",
    });
  const knowledge =
    (expected === undefined || issues.length === 0) && repositoryKnowledgeInspectionRequired
      ? await inspectLifecycleKnowledge(
          { root: checkoutRoot, repositoryRevision: currentRepository.revision, materialization },
          root,
          knowledgeEvidence,
        )
      : null;
  issues.push(...(knowledge?.issues ?? []));
  const activation = await readTerminalActivationReceipts(root);
  const runtimeActivation = await inspectTerminalRuntimeActivation(root, activation);
  return remember({
    schemaVersion: 1,
    status: issues.length === 0 ? "current" : "action_required",
    repositoryRoot: root,
    issues,
    knowledgeAdvisories: knowledge?.advisories ?? [],
    ...(knowledge == null || knowledge.recorded === null
      ? {}
      : { knowledgeRecorded: knowledge.recorded }),
    serviceAdvisories: replicaService.advisories,
    activation,
    runtimeActivation,
    activationReadiness: terminalActivationReadiness(runtimeActivation),
    repositoryChange,
    workspace,
  });
}
