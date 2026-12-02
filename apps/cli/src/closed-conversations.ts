// Which conversations closed while a worktree of theirs stayed (ADR-0700): they hold no branch any
// more. A launch record says whether its conversation is closed; once the bounded records dropped
// it, the cleanup report does, which lists the worktree until it is gone.
import { realpath } from "node:fs/promises";

import type { AgentWorkspace } from "@lervo/agent-workforce";

import {
  conversationCleanupReportPath,
  readConversationCleanupReport,
} from "./conversation-cleanup-report.js";
import { hostedLaunchRecordsPath, readHostedLaunchRecords } from "./hosted-launch-records.js";

const real = (path: string) => realpath(path).catch(() => path);

/** Tells a closed conversation's generation; what cannot be read counts as open. */
export async function closedConversations(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<(workspace: AgentWorkspace) => Promise<boolean>> {
  const launches = await readHostedLaunchRecords(hostedLaunchRecordsPath(environment)).catch(
    () => [],
  );
  // The newest launch decides, so a conversation that is opened again holds its branch again.
  const closed = new Map(
    launches.map((record) => [record.workspaceId, record.retiredAt !== undefined]),
  );
  const reading = await readConversationCleanupReport(
    conversationCleanupReportPath(environment),
  ).catch(() => null);
  const kept = reading?.status === "read" ? reading.report.kept : [];
  const left = new Set(
    await Promise.all(kept.filter((entry) => entry.closed).map((entry) => real(entry.path))),
  );
  return async ({ conversationId, ownerWorkspacePath }) =>
    closed.get(conversationId ?? "") ??
    (ownerWorkspacePath !== undefined && left.has(await real(ownerWorkspacePath)));
}
