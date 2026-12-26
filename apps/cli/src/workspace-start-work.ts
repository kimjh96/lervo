// The record of a conversation an agent starts (ADR-0700): the work is given to its lead there, as a
// record of its own or under the starter's record it names, so its result comes back like any other.
import { workRecordEventSchemaVersion, writerEventSchemaVersion } from "@lervo/event-contract";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import { assignWork, type WorkLedger, type WorkMove } from "@lervo/repository-knowledge";
import {
  moveWork,
  readWorkLedger,
  WorkRecordsInactiveError,
} from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import { defaultHostedProvider } from "./hosted-session-adapters.js";
import { callerOfWork } from "./work-caller.js";
import { refusalText } from "./work-command-text.js";
import { refuseRuleDeniedMove } from "./work-rule-move-refusal.js";
import { addCheckedMove, pendingRulePoints, recordRulePoints } from "./work-rule-point-results.js";
import { newWorkItemId } from "./work-room-ports.js";
import { registeredRepository } from "./workspace-launch-service.js";

/**
 * Gives the work to the lead of the conversation that was prepared, and returns what could not be
 * recorded of the owner rules the move kept (ADR-0743), or "" when nothing was missed.
 */
export type GiveWork = (workspaceId: string) => Promise<string>;

export interface StartedWork {
  readonly repository: string;
  readonly agentId: string;
  readonly title: string;
  readonly doneWhen: string;
  /** The starter's record the work is a step of, or null for a record of its own. */
  readonly parentId?: string | null;
  /** The provider the conversation runs on, as `--provider` names it; Claude when it names none. */
  readonly provider?: string;
  readonly now: Date;
}

/** No conversation has this ID: it only asks whether the work could be given at all. */
const NO_CONVERSATION = `wsp_${"0".repeat(24)}`;

function checked(move: WorkMove): void {
  if (!move.ok) throw new CommandFailure(move.code, refusalText(move.code, move.involves));
}

async function inStore<T>(root: string, work: (storage: ProjectStorage) => T): Promise<T> {
  const storage = await openProjectStorage(root);
  try {
    return work(storage);
  } finally {
    await storage.close();
  }
}

/** How to give the work, checked now; throws the refusal when it could not be given. */
export async function givesWorkThere(
  work: StartedWork,
  environment: NodeJS.ProcessEnv,
): Promise<GiveWork> {
  const { repositoryRoot } = await registeredRepository(work.repository);
  const caller = await callerOfWork(environment, { evidenceRoot: repositoryRoot });
  // ADR-0743, the `work_record` point: the lead is given work of its own, never a review, in a
  // conversation that runs on the provider the start names.
  const kept = pendingRulePoints();
  addCheckedMove(
    kept,
    await refuseRuleDeniedMove(
      { repositoryRoot, caller, now: work.now },
      work.agentId,
      "assign",
      false,
      { provider: work.provider ?? defaultHostedProvider },
    ),
  );
  const itemId = newWorkItemId();
  const decide = (workspaceId: string) => (ledger: WorkLedger) =>
    assignWork(ledger, {
      itemId,
      by: caller.agent,
      to: { kind: "agent", agentId: work.agentId, workspaceId },
      parentId: work.parentId ?? null,
      title: work.title,
      doneWhen: work.doneWhen,
      after: [],
      now: work.now.toISOString(),
    });
  await inStore(repositoryRoot, (storage) => {
    if (writerEventSchemaVersion(storage.writableEventSchemaVersion) < workRecordEventSchemaVersion)
      throw new WorkRecordsInactiveError();
    checked(decide(NO_CONVERSATION)(readWorkLedger(storage)));
  });
  return async (workspaceId) => {
    await inStore(repositoryRoot, (storage) =>
      checked(moveWork(storage, decide(workspaceId), { now: work.now.toISOString() })),
    );
    return recordRulePoints(repositoryRoot, kept);
  };
}
