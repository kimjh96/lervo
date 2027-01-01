// Codex knowledge delivery (ADR-0687, delivery, "Capabilities"; Orin's condition 2). Codex runs a
// repository's pre-tool hook only in a path its owner trusted, and Lervo never asks for that trust,
// so a session is `next_tool_call` only once Lervo has seen its hook run.
import { codexKnowledge } from "@lervo/adapter-codex/knowledge";
import { KNOWLEDGE_HOOK_TOOLS } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { promptKnowledge } from "../src/terminal-session-knowledge.js";
import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { io, repository } from "./knowledge-delivery-fixture.js";

const thread = "thread-1";

const prompt = (root: string) =>
  promptKnowledge({
    characterLimit: async () => null,
    evidenceRoot: root,
    executionRoot: root,
    provider: "codex",
    providerSessionId: thread,
    agentId: null,
    deadline: performance.now() + 5_000,
    now: new Date(),
  });

async function codexTool(root: string, command: string) {
  const output = io(
    root,
    JSON.stringify({
      hook_event_name: "PreToolUse",
      session_id: thread,
      turn_id: "turn-1",
      tool_name: "Bash",
      tool_input: { command },
      tool_use_id: "call-1",
      cwd: root,
      transcript_path: null,
    }),
  );
  expect(
    await runTerminalHookCommand(
      ["--provider", "codex", "--contract", "2", "--knowledge"],
      output.value,
      { createTerminalStageObservation: () => new DisabledTerminalStageObservation() },
    ),
  ).toBe(0);
  return JSON.parse(output.stdout.join("")) as {
    hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
  };
}

describe("Codex knowledge delivery (ADR-0687)", () => {
  it("declares the same pre-tool tools in the installer and the adapter", () => {
    expect(KNOWLEDGE_HOOK_TOOLS.codex).toBe(codexKnowledge.knowledgeTools);
  });

  it("delivers with each prompt until its hook runs, and never asks to trust the worktree", async () => {
    const root = await repository();
    const first = await prompt(root);
    expect(first).toContain("Respond in Korean.");
    expect(first).not.toMatch(/trust|\/hooks/iu);
    // Lervo sees no Codex compaction, so the next prompt carries its rules again.
    expect(await prompt(root)).toContain("Respond in Korean.");
    expect(
      (await readTerminalKnowledgeSession(root, "codex", thread)).preToolHookObservedAt,
    ).toBeNull();
  });

  it("remembers no earlier turn's files, whose rules every prompt would bring again (ADR-1054)", async () => {
    const root = await repository();
    await writeTerminalKnowledgeSession(
      root,
      "codex",
      thread,
      {
        ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
        preToolHookObservedAt: new Date().toISOString(),
        writtenPaths: ["apps/a.ts"],
      },
      new Date(),
    );
    await prompt(root);
    const next = await readTerminalKnowledgeSession(root, "codex", thread);
    expect(next.writtenPaths).toBeUndefined();
    expect(next.lastWrittenPaths).toBeUndefined();
    expect(next.writtenRulesDue).toBeUndefined();
  });

  it("remembers no earlier turn's actions, whose rules every prompt would bring again (ADR-1078)", async () => {
    const root = await repository();
    await codexTool(root, "git commit -m x");
    expect((await readTerminalKnowledgeSession(root, "codex", thread)).actionsTaken).toEqual([
      "commit",
    ]);
    await prompt(root);
    const next = await readTerminalKnowledgeSession(root, "codex", thread);
    expect(next.actionsTaken).toBeUndefined();
  });

  it("moves to the pre-tool hook once it runs, which denies a commit whose rules are unseen", async () => {
    const root = await repository();
    const commit = await codexTool(root, "git commit -m x");
    expect(commit.hookSpecificOutput?.permissionDecision).toBe("deny");
    expect(commit.hookSpecificOutput?.permissionDecisionReason).toContain(
      "Use Conventional Commits.",
    );
    const observed = await readTerminalKnowledgeSession(root, "codex", thread);
    expect(observed.preToolHookObservedAt).not.toBeNull();
    expect(Object.keys(observed.delivered).length).toBeGreaterThan(0);
    // Its prompts carry nothing now, and each empties what it was given, for its tool calls to bring.
    expect(await prompt(root)).toBeNull();
    expect((await readTerminalKnowledgeSession(root, "codex", thread)).delivered).toEqual({});
  });
});
