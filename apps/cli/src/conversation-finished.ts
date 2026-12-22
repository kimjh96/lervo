// When a sub-conversation's work is finished (ADR-0700): its profile says so once all its records
// have ended, and takes it back when work comes in again. The interface reads the profile and asks
// to close the conversation; closing checks everything again (`conversation-closing.ts`).
import type { WorkLedger } from "@lervo/repository-knowledge";

import {
  conversationCleanupReportPath,
  forgetOpen,
  type KeptEntry,
  readConversationCleanupReport,
} from "./conversation-cleanup-report.js";
import { conversationWorkFinished } from "./conversation-work.js";
import { worktreeState } from "./conversation-worktree-state.js";
import {
  changeHostedConversationProfile,
  hostedConversationProfilesPath,
  readHostedConversationProfiles,
} from "./hosted-conversation-profiles.js";
import { openConversationAbove } from "./hosted-launch-conversations.js";
import {
  type HostedLaunchRecord,
  hostedLaunchRecordsPath,
  hostedWorkspaceIds,
  isConversationLead,
  readHostedLaunchRecords,
} from "./hosted-launch-records.js";

interface SubConversation {
  readonly workspaceId: string;
  /** The open conversation above it, where work that waits for the owner goes on (ADR-0879). */
  readonly above: string | null;
}

/** The open sub-conversations of a project: those an agent's conversation started (ADR-0666). */
async function projectSubConversations(
  path: string,
  projectId: string,
): Promise<SubConversation[]> {
  const leads = new Map<string, HostedLaunchRecord>();
  const records = await readHostedLaunchRecords(path);
  for (const record of records)
    if (record.projectId === projectId && isConversationLead(record, record.workspaceId))
      leads.set(record.workspaceId, record);
  return [...leads.values()]
    .filter((record) => record.parent !== undefined && record.retiredAt === undefined)
    .map((record) => ({
      workspaceId: record.workspaceId,
      above: openConversationAbove(records, record),
    }));
}

/** Whether what kept a finished conversation open may be gone by now. */
async function mayClose(kept: KeptEntry): Promise<boolean> {
  // What runs in it, or waits for integration, only closing itself can tell.
  if (kept.reason === "in_use" || kept.reason === "waits_for_integration") return true;
  return (await worktreeState(kept.path)).kind !== "open";
}

/**
 * Notes which sub-conversations of a project are finished now, after one of its records changed. It
 * looks at all of them, so a note that was missed is made up by the next. One that was kept open is
 * noted anew once what kept it is gone, so it is tried again; nothing looks by the clock.
 */
export async function noteFinishedConversations(
  projectId: string,
  ledger: WorkLedger,
  environment: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): Promise<void> {
  const records = hostedLaunchRecordsPath(environment);
  const path = hostedConversationProfilesPath(environment);
  const report = conversationCleanupReportPath(environment);
  const conversations = await projectSubConversations(records, projectId);
  if (conversations.length === 0) return;
  const profiles = await readHostedConversationProfiles(path);
  const reading = await readConversationCleanupReport(report);
  const open = reading.status === "read" ? reading.report.kept.filter((item) => !item.closed) : [];
  for (const { workspaceId, above } of conversations) {
    const finished = conversationWorkFinished(ledger, workspaceId, above);
    const known = profiles.get(workspaceId)?.doneAt !== undefined;
    const kept = open.find((entry) => entry.workspaceId === workspaceId);
    const again = finished && known && kept !== undefined && (await mayClose(kept));
    if (finished === known && !again) continue;
    const doneAt = finished ? now.toISOString() : null;
    const launched = await hostedWorkspaceIds(records);
    await changeHostedConversationProfile(path, workspaceId, { doneAt }, launched, now);
    if (!finished) await forgetOpen(report, workspaceId);
  }
}
