import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import type { CapturedRepositorySnapshot } from "@lervo/orchestrator";
import { openExistingProjectStorage, openProjectStorage } from "@lervo/project-storage";
import {
  EvidenceWhenCited,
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
  inspectDeclaredTurnKnowledgeGates,
  inspectTerminalRepositoryKnowledge,
  readRecordedTerminalRepositoryKnowledge,
} from "./terminal-knowledge-lifecycle-inspection.js";
import type { KeepReadings } from "./terminal-knowledge-lifecycle-readings.js";
import { terminalIntegrationIssues } from "./terminal-integration-repair.js";
import { inspectTerminalRepositoryReplicaService } from "./terminal-repository-replica-service-inspection.js";
import { inspectTurnDeclaration } from "./terminal-turn-declaration-inspection.js";
import { inspectTerminalWorkspace } from "./terminal-workspace-lifecycle.js";
import { failureIdentity } from "./work-save-failures.js";
import { WORKSTREAM_STATE_INVALID, WorkstreamProblem } from "./workstream-problem.js";
import { recordedCurrentWorkstream } from "./workstream-first-history.js";

/**
 * A healthy background owner settles canonicalization and knowledge for every observed change, so
 * a direct turn then owes no synchronous declaration (the ADR-0433 activation condition). `root`
 * is the repository, never a linked worktree: only the repository's checkout runs a resident
 * (ADR-0675).
 */
export async function terminalTurnDeclarationRequired(root: string): Promise<boolean> {
  return (await inspectKnowledgeResidentHealth(root)).status !== "healthy";
}

/** Whether an inspection collects the knowledge lifecycle or takes the last recorded one. */
type KnowledgeEvidence = "collected" | "as_recorded";

/** What a reader that already holds part of the inspection hands it. */
interface LifecycleInspectionReads {
  knowledgeEvidence?: KnowledgeEvidence;
  /** A capture of `checkoutRoot` the caller already started, taken instead of a second one. */
  repositoryCapture?: Promise<CapturedRepositorySnapshot>;
  /** For a foreground command: an inspection keeps what each file came to for the next one. */
  keepReadings?: KeepReadings;
}

/**
 * The checkout's knowledge lifecycle. `as_recorded` takes the last one recorded, for this revision
 * or an earlier one, and inspects completely only when none was ever recorded (ADR-0923): an
 * inspection reads the whole repository and the whole event log. The end of a turn asks only for
 * the gates of what it declared, and gets no advisories.
 */
async function inspectLifecycleKnowledge(
  coordinates: Omit<Parameters<typeof inspectTerminalRepositoryKnowledge>[0], "evidence">,
  repositoryRoot: string,
  knowledgeEvidence: KnowledgeEvidence | "declared_turn_gates",
) {
  const recorded =
    knowledgeEvidence === "as_recorded"
      ? await readRecordedTerminalRepositoryKnowledge({
          root: coordinates.root,
          repository: coordinates.repository,
          materialization: coordinates.materialization,
          repositoryRoot,
        })
      : null;
  if (recorded !== null) {
    const { issues, advisories, current, recordedAt } = recorded;
    return { issues, advisories, recorded: { current, at: recordedAt } };
  }
  const input = {
    ...coordinates,
    evidence: new EvidenceWhenCited(coordinates.root, () =>
      collectLocalKnowledgeSources(coordinates.root),
    ),
  };
  if (knowledgeEvidence === "declared_turn_gates") {
    const issues = await inspectDeclaredTurnKnowledgeGates(input);
    return { issues, advisories: undefined, recorded: null };
  }
  const inspected = await inspectTerminalRepositoryKnowledge(input);
  return { ...inspected, recorded: null };
}

/**
 * The checkpoint and declaration a turn owes on its workstream, and whether its declaration asks
 * for the knowledge inspection; null when no declaration was read.
 */
async function inspectLifecycleWorkstream({
  root,
  checkoutRoot,
  expected,
  changed,
  revision,
}: {
  root: string;
  checkoutRoot: string;
  expected: PreparedTerminalTurnExpectation | undefined;
  changed: boolean;
  revision: string;
}): Promise<{
  issues: TerminalLifecycleInspection["issues"];
  knowledgeInspectionRequired: boolean | null;
}> {
  const issues: TerminalLifecycleInspection["issues"] = [];
  let knowledgeInspectionRequired: boolean | null = null;
  // Outside a turn this only reads, so a project that never made a store keeps none.
  const workstreamStorage = await (expected === undefined
    ? openExistingProjectStorage(root)
    : openProjectStorage(root));
  try {
    const current =
      workstreamStorage === null
        ? null
        : await recordedCurrentWorkstream(workstreamStorage, checkoutRoot);
    const checkpointRequired = expected === undefined || changed;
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
      workstreamStorage !== null &&
      expected !== undefined &&
      changed &&
      (await terminalTurnDeclarationRequired(root))
    ) {
      const declared = inspectTurnDeclaration(workstreamStorage.events, expected, revision);
      issues.push(...declared.issues);
      knowledgeInspectionRequired = declared.knowledgeInspectionRequired;
    }
  } catch (error) {
    issues.push({
      code: error instanceof WorkstreamProblem ? error.code : WORKSTREAM_STATE_INVALID,
      command: "lervo workstream current --json",
      cause: failureIdentity(error),
    });
  } finally {
    await workstreamStorage?.close();
  }
  return { issues, knowledgeInspectionRequired };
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
  {
    knowledgeEvidence = "collected",
    repositoryCapture,
    keepReadings,
  }: LifecycleInspectionReads = {},
): Promise<TerminalLifecycleInspection> {
  // Execution-evidence sources scan the whole event log; only knowledge inspection needs them.
  const currentRepository = await (repositoryCapture ??
    captureTerminalRepositorySnapshot(checkoutRoot));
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
  const workstream = await inspectLifecycleWorkstream({
    root,
    checkoutRoot,
    expected,
    changed: repositoryChange.changed,
    revision: currentRepository.revision,
  });
  issues.push(...workstream.issues);
  repositoryKnowledgeInspectionRequired =
    workstream.knowledgeInspectionRequired ?? repositoryKnowledgeInspectionRequired;
  const terminal = await inspectTerminalIntegration(checkoutRoot);
  issues.push(...terminalIntegrationIssues(terminal, checkoutRoot));
  const knowledge =
    (expected === undefined || issues.length === 0) && repositoryKnowledgeInspectionRequired
      ? await inspectLifecycleKnowledge(
          {
            root: checkoutRoot,
            repository: currentRepository,
            materialization,
            keepReadings,
          },
          root,
          expected === undefined ? knowledgeEvidence : "declared_turn_gates",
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
    ...(knowledge === null
      ? { knowledgeAdvisories: [] }
      : knowledge.advisories === undefined
        ? {}
        : { knowledgeAdvisories: knowledge.advisories }),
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
