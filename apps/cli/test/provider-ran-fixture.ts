// A provider having run a hosted session, for tests that open or join it again afterwards.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { claudeTranscriptPath } from "@lervo/adapter-claude";

import { locateWorkspaceSession } from "../src/workspace-launch-service.js";
import { openWorkspace } from "../src/workspace-open-service.js";

/**
 * Leaves the record Claude Code writes once a session's first message arrives, under the test's
 * `CLAUDE_CONFIG_DIR`, so the core resumes the session instead of starting it under its ID.
 */
export async function providerRan(sessionId: string, workingDirectory: string): Promise<void> {
  const transcript = claudeTranscriptPath({ sessionId, workingDirectory });
  await mkdir(dirname(transcript), { recursive: true });
  await writeFile(transcript, "");
}

/** Lets the provider run the workspace's newest recorded session. */
export async function providerRanWorkspace(workspaceId: string): Promise<void> {
  const { previous, workingDirectory } = await locateWorkspaceSession(workspaceId);
  await providerRan(previous.sessionId, workingDirectory);
}

/** Opens a workspace whose session the provider ran, as the ADE reopens a conversation. */
export async function openRanWorkspace(
  ...arguments_: Parameters<typeof openWorkspace>
): ReturnType<typeof openWorkspace> {
  await providerRanWorkspace(arguments_[0]);
  return openWorkspace(...arguments_);
}
