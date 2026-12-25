// `attention.read` (operating attention, "In the application"): what only a person can solve on
// this host or in one project's repository, for the ADE's sidebar footer. It reads those kinds
// alone, so its cost follows what can be shown and not the whole attention report's, and it leaves
// out what the ADE already shows: work records, and an outdated core. Whether an item needs a
// person stays `attributeOperatingAttention`'s decision; a check that fails is named as unread.
import type { OperatingAttentionItemV1 } from "@lervo/application-contract";
import { listKeptSaves } from "@lervo/repository-knowledge";
import {
  CONVERGENCE_OWNER_HOST_PATH,
  convergenceOwnerFenceReading,
  DENIAL_EFFECTS_PATH,
  observeStaleGitIndexLock,
  readDenialEffects,
  readTurnJudgmentRecord,
} from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  resolveRegisteredRepository,
} from "@lervo/repository-registry";
import type { AttentionReadResult } from "@lervo/session-host-contract";
import { dirname } from "node:path";

import { agentMemoryUnattributedAttentionItems } from "./agent-memory-unattributed-attention.js";
import {
  CLI_RESIDENT_LABEL,
  CLI_RESIDENT_RESTART_COMMAND,
  cliResidentAttentionItems,
} from "./cli-resident-attention.js";
import { observeCliResidents } from "./cli-resident-inspection.js";
import { conversationCleanupAttentionItems } from "./conversation-cleanup-attention.js";
import {
  conversationCleanupReportPath,
  readConversationCleanupReport,
} from "./conversation-cleanup-report.js";
import { denialEffectAttentionItems } from "./denial-effect-attention.js";
import { gitIndexLockAttentionItems } from "./git-index-lock-attention.js";
import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { setAsideFiles } from "./hosted-launch-set-aside.js";
import { keptSaveAttentionItems } from "./kept-save-attention.js";
import { knowledgeConvergenceAttentionItems } from "./knowledge-convergence-attention.js";
import { launchRecordsAttentionItems } from "./launch-records-attention.js";
import { agentMemoryUnattributedReading } from "./memory-session-agent.js";
import { attributeOperatingAttention } from "./operating-attention-ownership.js";
import { sessionBlockAttentionItems } from "./session-block-attention.js";
import { sessionBlockReading } from "./session-block-size.js";
import {
  turnJudgmentsUnreadableItem,
  turnJudgmentsUpgradeCommand,
} from "./turn-judgment-attention.js";
import { unavailableWork } from "./work-attention.js";
import { workAttentionItems } from "./work-attention-items.js";
import { foreignWorktreeAttentionItems, foreignWorktrees } from "./workspace-worktree-attention.js";

type AttentionItem = AttentionReadResult["items"][number];

/** The project the interface shows, and when it is read. */
export interface OwnerAttentionPlace {
  readonly repositoryRoot: string;
  readonly projectId: string;
  readonly now: Date;
}

/** One check: the items it raises, and whether part of what it reads could not be told. */
export interface OwnerAttentionCheck {
  readonly items: readonly OperatingAttentionItemV1[];
  readonly partial?: boolean;
}

/** Every check by the code it is named with when it fails; a check that rejects is unread. */
export type OwnerAttentionChecks = Readonly<
  Record<string, (place: OwnerAttentionPlace) => Promise<OwnerAttentionCheck>>
>;

/** What a reading that is there and does not read becomes: a failed check, never an empty one. */
function readable<T>(reading: T | "unreadable"): T {
  if (reading === "unreadable") throw new Error("The record is there and does not read.");
  return reading;
}

const checks: OwnerAttentionChecks = {
  git_index_lock_stale: async ({ repositoryRoot }) => ({
    items: gitIndexLockAttentionItems(await observeStaleGitIndexLock(repositoryRoot)),
  }),
  knowledge_save_kept: async ({ repositoryRoot }) => ({
    items: keptSaveAttentionItems(await listKeptSaves(repositoryRoot)),
  }),
  agent_memory_unattributed: async ({ repositoryRoot, now }) => ({
    items: agentMemoryUnattributedAttentionItems(
      readable(await agentMemoryUnattributedReading(repositoryRoot)),
      now,
    ),
  }),
  workspace_worktree_foreign: async ({ repositoryRoot, projectId }) => {
    const { foreign, partial } = await foreignWorktrees(repositoryRoot, projectId);
    return { items: foreignWorktreeAttentionItems(foreign), partial };
  },
  // Lervo went on from a file it set aside; only a folder it cannot list needs a person.
  launch_records_set_aside: async () => ({
    items: launchRecordsAttentionItems(
      await setAsideFiles(hostedLaunchRecordsPath()).then(
        () => [],
        () => null,
      ),
    ),
  }),
  cli_resident_stale: async () => {
    const observation = await observeCliResidents();
    return {
      // The ADE offers the restart of an outdated core itself, as "Lervo updated".
      items: cliResidentAttentionItems(observation).filter(
        ({ resident }) => resident !== "application_serve",
      ),
      partial: observation.status === "unavailable" || observation.unknownCount > 0,
    };
  },
  session_block_unsupported: async ({ repositoryRoot }) => ({
    items: sessionBlockAttentionItems(readable(await sessionBlockReading(repositoryRoot))),
  }),
  turn_judgments_unreadable: async ({ repositoryRoot, now }) => {
    const record = await readTurnJudgmentRecord(repositoryRoot, now);
    return {
      items: record.status === "unreadable" ? [turnJudgmentsUnreadableItem(record.reason)] : [],
    };
  },
  denial_effects_unaudited: async ({ repositoryRoot, now }) => ({
    items: denialEffectAttentionItems(await readDenialEffects(repositoryRoot, now)),
  }),
  conversation_cleanup_degraded: async ({ projectId, now }) => ({
    items: conversationCleanupAttentionItems(
      await readConversationCleanupReport(conversationCleanupReportPath()),
      projectId,
      now,
    ),
  }),
  work_records_unavailable: async ({ repositoryRoot }) => {
    const { records, fold } = await unavailableWork(repositoryRoot);
    return {
      items: workAttentionItems({
        unavailableWorkRecords: records === null ? [] : [records],
        unkeptWorkLedgerFolds: fold === null ? [] : [fold],
      }),
    };
  },
  knowledge_convergence_owner: async ({ repositoryRoot }) => ({
    items: knowledgeConvergenceAttentionItems({
      owner: readable(await convergenceOwnerFenceReading(repositoryRoot)),
    }),
  }),
};

/** What the interface needs to say `item`: where it is, what it is about, and which next step. */
function shown(item: OperatingAttentionItemV1): AttentionItem {
  const base = {
    id: item.itemId,
    code: item.kind,
    path: null,
    name: null,
    command: null,
    reason: null,
  };
  switch (item.kind) {
    case "git_index_lock_stale":
    case "workspace_worktree_foreign":
    case "work_ledger_fold_unkept":
    case "work_records_unavailable":
      return { ...base, path: item.path };
    case "knowledge_save_kept":
      return { ...base, path: item.path, name: item.savedPath };
    case "agent_memory_unattributed":
      return { ...base, path: hostedLaunchRecordsPath() };
    case "launch_records_set_aside":
      return { ...base, path: dirname(hostedLaunchRecordsPath()) };
    case "cli_resident_stale":
      return {
        ...base,
        name: CLI_RESIDENT_LABEL[item.resident],
        command: CLI_RESIDENT_RESTART_COMMAND[item.resident],
        reason: item.resident,
      };
    case "session_block_unsupported":
      return {
        ...base,
        name: item.version === null ? item.provider : `${item.provider} ${item.version}`,
      };
    case "turn_judgments_unreadable":
      return {
        ...base,
        path: item.path,
        command: turnJudgmentsUpgradeCommand(item.reason),
        reason: item.reason,
      };
    case "denial_effects_unaudited":
      return { ...base, path: DENIAL_EFFECTS_PATH };
    case "conversation_cleanup_degraded":
      return { ...base, path: conversationCleanupReportPath() };
    case "knowledge_convergence_owner":
      return { ...base, path: CONVERGENCE_OWNER_HOST_PATH };
    default:
      return base;
  }
}

/** What only a person can solve at `place`, and the checks that did not finish. */
export async function ownerAttention(
  place: OwnerAttentionPlace,
  using: OwnerAttentionChecks = checks,
): Promise<AttentionReadResult> {
  const readings = await Promise.all(
    Object.entries(using).map(async ([code, check]) => ({
      code,
      ...(await check(place).catch((): OwnerAttentionCheck => ({ items: [], partial: true }))),
    })),
  );
  return {
    items: readings
      .flatMap(({ items }) => items)
      .filter((item) => attributeOperatingAttention(item, place.now).requiresUserAction)
      .map(shown),
    unread: readings.filter(({ partial }) => partial === true).map(({ code }) => code),
  };
}

/** `attention.read`: rejects for a project that is not registered or cannot be read. */
export async function readOwnerAttention(
  arguments_: Record<string, unknown>,
): Promise<AttentionReadResult> {
  const projectId = typeof arguments_.projectId === "string" ? arguments_.projectId : "";
  const { repositoryRoot } = await resolveRegisteredRepository({
    registryPath: defaultRepositoryRegistryPath(),
    projectId,
  });
  return ownerAttention({ repositoryRoot, projectId, now: new Date() });
}
