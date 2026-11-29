// What a conversation's workstream binding looks like from its worktree and its repository, for
// tests that retire or sweep conversations.
import { expect } from "vitest";

import { readWorkstreamConversationBindings } from "@lervo/repository-knowledge";

import { runCli } from "../src/main.js";

/** Selects the worktree's workstream, as each prompt does, so its conversation is bound. */
export async function selectWorkstreamIn(worktree: string): Promise<void> {
  const stderr: string[] = [];
  const code = await runCli(["workstream", "current", "--json"], {
    cwd: worktree,
    stdout: () => undefined,
    stderr: (message) => stderr.push(message),
  });
  expect(code, stderr.join("")).toBe(0);
}

/** The conversations the repository binds to a workstream. */
export async function boundConversations(repository: string): Promise<string[]> {
  const bindings = await readWorkstreamConversationBindings(repository);
  return (bindings?.bindings ?? []).map((binding) => binding.conversationId);
}
