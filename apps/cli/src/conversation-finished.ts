// When a sub-conversation's work is finished (ADR-0700): its profile says so once all its records
// have ended, and takes it back when work comes in again. The interface reads the profile and asks
// to close the conversation; closing checks everything again (`conversation-closing.ts`).
import type { WorkLedger } from "@lervo/repository-knowledge";

import { conversationCleanupReportPath, forgetKept } from "./conversation-cleanup-report.js";
import { conversationWorkFinished } from "./conversation-work.js";
import {
  changeHostedConversationProfile,
  hostedConversationProfilesPath,
  readHostedConversationProfiles,
} from "./hosted-conversation-profiles.js";
import {
  hostedLaunchRecordsPath,
  hostedWorkspaceIds,
  projectSubConversations,
} from "./hosted-launch-records.js";

/**
 * Notes which sub-conversations of a project are finished now. It looks at all of them, so a note
 * that was missed is made up by the next.
 */
export async function noteFinishedConversations(
  projectId: string,
  ledger: WorkLedger,
  environment: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): Promise<void> {
  const records = hostedLaunchRecordsPath(environment);
  const path = hostedConversationProfilesPath(environment);
  const conversations = await projectSubConversations(records, projectId);
  if (conversations.length === 0) return;
  const profiles = await readHostedConversationProfiles(path);
  for (const workspaceId of conversations) {
    const finished = conversationWorkFinished(ledger, workspaceId);
    if (finished === (profiles.get(workspaceId)?.doneAt !== undefined)) continue;
    const kept = await hostedWorkspaceIds(records);
    await changeHostedConversationProfile(path, workspaceId, { done: finished }, kept, now);
    if (!finished) await forgetKept(conversationCleanupReportPath(environment), workspaceId);
  }
}
