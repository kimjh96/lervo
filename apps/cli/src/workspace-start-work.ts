// The record of a conversation an agent starts (ADR-0700): the work is given to its lead there, as a
// record of its own or under the starter's record it names, so its result comes back like any other.
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import { assignWork, type WorkLedger, type WorkMove } from "@lervo/repository-knowledge";
import { moveWork, readActiveWorkLedger } from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import { defaultHostedProvider } from "./hosted-session-adapters.js";
import { callerOfWork } from "./work-caller.js";
import { refusalText } from "./work-command-text.js";
import { namedOrigin } from "./work-named-origin.js";
import { refuseRuleDeniedMove } from "./work-rule-move-refusal.js";
import { addCheckedMove, pendingRulePoints, recordRulePoints } from "./work-rule-point-results.js";
import { newWorkItemId } from "./work-room-ports.js";
import { registeredRepository } from "./workspace-launch-service.js";

/**
 * Gives the work to the lead of the conversation that was prepared, and returns what the starter is
 * told beside it: that messages near the work did not read (ADR-1057), and what could not be
 * recorded of the owner rules the move kept (ADR-0743). "" when there is nothing to tell.
 */
export type GiveWork = (workspaceId: string) => Promise<string>;

export interface StartedWork {
  readonly repository: string;
  readonly agentId: string;
  readonly title: string;
  readonly doneWhen: string;
  /** The starter's record the work is a step of, or null for a record of its own. */
  readonly parentId?: string | null;
  /** The owner's message the work comes from, as `--from` says it; undefined when it says none. */
  readonly from: string | undefined;
  /** The provider the conversation runs on, as `--provider` names it; Claude when it names none. */
  readonly provider?: string;
  readonly now: Date;
}

/** No conversation has this ID: it only asks whether the work could be given at all. */
const NO_CONVERSATION = `wsp_${"0".repeat(24)}`;

function checked(move: WorkMove): void {
  if (!move.ok) throw new CommandFailure(move.code, refusalText(move.code, move.involves));
}

async function inStore<T>(
  root: string,
  work: (storage: ProjectStorage) => T | Promise<T>,
): Promise<T> {
  const storage = await openProjectStorage(root);
  try {
    return await work(storage);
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
  const parentId = work.parentId ?? null;
  const decide = (origin: string | null, workspaceId: string) => (ledger: WorkLedger) =>
    assignWork(ledger, {
      itemId,
      by: caller.agent,
      to: { kind: "agent", agentId: work.agentId, workspaceId },
      parentId,
      title: work.title,
      doneWhen: work.doneWhen,
      after: [],
      origin,
      now: work.now.toISOString(),
    });
  const { origin, note } = await inStore(repositoryRoot, async (storage) => {
    const ledger = readActiveWorkLedger(storage);
    const turnItem = ledger.sessions.get(caller.sessionDigest)?.itemId ?? null;
    const named = await namedOrigin({
      root: repositoryRoot,
      ledger,
      from: work.from,
      title: work.title,
      agentId: caller.agent.agentId,
      near: [parentId, turnItem].filter((nearId) => nearId !== null),
      now: work.now,
    });
    checked(decide(named.origin, NO_CONVERSATION)(ledger));
    return named;
  });
  return async (workspaceId) => {
    await inStore(repositoryRoot, (storage) =>
      checked(moveWork(storage, decide(origin, workspaceId), { now: work.now.toISOString() })),
    );
    const uncounted = await recordRulePoints(repositoryRoot, kept);
    return [note, uncounted].filter((line) => line !== "").join("\n");
  };
}
