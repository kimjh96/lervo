// ADR-1101: the prompt hook's answer, put together from a real checkout, stays within what the
// provider shows whole, and what had no room is not taken for shown.
import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { runAgentMemoryCommand } from "../src/agent-memory-command.js";
import { runAgentCommand } from "../src/agent-command.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { recordOutgrownCommand } from "../src/hosted-outgrown-command.js";
import {
  EVERY_REPLY_ENDING_BUDGET_MS,
  type LoadedEveryReplyEnding,
} from "../src/terminal-every-reply-rules.js";
import { terminalPromptAnswer } from "../src/terminal-prompt-answer.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { oldRoomMessagesPath } from "../src/old-room-messages.js";
import { prepareTerminalPromptContext } from "../src/terminal-prompt-context.js";
import { deliveries, io, repository, tool } from "./knowledge-delivery-fixture.js";

// The preparation can be held until something else happened, or given a workstream it delivered.
vi.mock("../src/terminal-prompt-context.js", async (original) => {
  const actual = await original<typeof import("../src/terminal-prompt-context.js")>();
  return {
    ...actual,
    prepareTerminalPromptContext: vi.fn(actual.prepareTerminalPromptContext),
  };
});
const preparing = vi.mocked(prepareTerminalPromptContext);
const prepare = preparing.getMockImplementation()!;

const LIMIT = claudeKnowledge.wholeAnswerCharacters!;
const sessions = ["1", "2", "3"].map((digit) => `${digit.repeat(8)}-4a1c-4c2e-9f3a-1d2e3f4a5b6c`);

beforeEach(() => {
  for (const name of ["LERVO_AGENT_ID", "LERVO_CONVERSATION_ID", "CLAUDE_CODE_SESSION_ID"])
    vi.stubEnv(name, "");
  return () => vi.unstubAllEnvs();
});

const ending = (characters: number): LoadedEveryReplyEnding => ({
  text: "RULES".padEnd(characters, "r"),
  ruleForms: [],
  fullRules: [],
  version: 1,
});

async function launch(sessionId: string, agentId?: string): Promise<void> {
  await recordHostedLaunch(hostedLaunchRecordsPath(), {
    schemaVersion: 1,
    workspaceId: `wsp_${"d".repeat(24)}`,
    sessionId,
    provider: "claude",
    projectId: "prj_promptanswer01",
    branch: "lervo/prompt-answer",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date().toISOString(),
    ...(agentId === undefined ? {} : { agentId }),
  });
}

async function answer(
  root: string,
  providerSessionId: string,
  everyReply: Promise<LoadedEveryReplyEnding | null>,
  prompt = "Go on.",
  provider: "claude" | "codex" = "claude",
) {
  const context = await terminalPromptAnswer({
    root,
    executionRoot: root,
    prompt,
    provider,
    providerSessionId,
    workspaceBinding: null,
    timing: new DisabledTerminalStageObservation(),
    observationId: "observation-1",
    environment: process.env,
    transcriptPath: undefined,
    deadlineMs: performance.now() + 15_000,
    occurredAt: new Date().toISOString(),
    everyReply,
  });
  // As the prompt hook does once the answer goes out.
  await context.markDelivered?.();
  return context;
}

/** An agent that keeps a short and a long decision, and the prompt that names both. */
async function agentWithMemory(root: string): Promise<{ agentId: string; prompt: string }> {
  const hired = io(root);
  expect(
    await runAgentCommand(["hire", "--role", "developer", "--write", "--json"], hired.value),
  ).toBe(0);
  const { agentId } = JSON.parse(hired.stdout.join("")) as { agentId: string };
  for (const session of sessions) await launch(session, agentId);
  for (const [subject, text] of [
    ["layout/long", "LONG ".padEnd(590, "l")],
    ["layout/short", "SHORT words."],
  ]) {
    const output = io(root);
    const args = ["record", "--kind", "decision", "--subject", subject!, "--text", text!];
    const environment = {
      LERVO_AGENT_ID: agentId,
      LERVO_CONVERSATION_ID: `wsp_${"d".repeat(24)}`,
      LERVO_USER_STATE_DIRECTORY: process.env.LERVO_USER_STATE_DIRECTORY!,
      CLAUDE_CODE_SESSION_ID: sessions[0]!,
    };
    const code = await runAgentMemoryCommand(
      [...args, "--path", "apps/"],
      output.value,
      environment,
    );
    expect(code, output.stderr.join("")).toBe(0);
  }
  await answer(root, sessions[2]!, Promise.resolve(null));
  return { agentId, prompt: "What do layout/long and layout/short say?" };
}

describe("the prompt hook's answer within the provider's limit", () => {
  it("chooses memory for the room left, and keeps what had none for a later prompt", async () => {
    const root = await repository(21);
    const { prompt } = await agentWithMemory(root);
    const [first, second] = sessions;
    const whole = await answer(root, first!, Promise.resolve(null), prompt);
    expect(whole.additionalContext).toContain("LONG lll");
    expect(whole.additionalContext).toContain("SHORT words.");
    // With these rules after it, the whole answer would pass the limit by 100 characters.
    const rules = ending(LIMIT - whole.additionalContext.length + 98);
    const fitted = await answer(root, second!, Promise.resolve(rules), prompt);
    expect(fitted.additionalContext.length).toBeLessThanOrEqual(LIMIT);
    expect(fitted.additionalContext.endsWith(`\n\n${rules.text}`)).toBe(true);
    expect(fitted.additionalContext).toContain("SHORT words.");
    expect(fitted.additionalContext).not.toContain("LONG");
    const later = await answer(root, second!, Promise.resolve(ending(10)), prompt);
    expect(later.additionalContext).toContain("LONG lll");
    expect(later.additionalContext).not.toContain("SHORT words.");
  });

  it("chooses memory beside rules that are read late", async () => {
    const root = await repository(21);
    const { prompt } = await agentWithMemory(root);
    const [first, second] = sessions;
    const whole = await answer(root, first!, Promise.resolve(null), prompt);
    const rules = ending(LIMIT - whole.additionalContext.length + 98);
    let read: (rules: LoadedEveryReplyEnding) => void = () => undefined;
    const reading = new Promise<LoadedEveryReplyEnding>((resolve) => (read = resolve));
    const answering = answer(root, second!, reading, prompt);
    setTimeout(() => read(rules), 1_000);
    const { additionalContext } = await answering;
    expect(additionalContext.length).toBeLessThanOrEqual(LIMIT);
    expect(additionalContext.endsWith(rules.text)).toBe(true);
    expect(additionalContext).toContain("SHORT words.");
    expect(additionalContext).not.toContain("LONG");
    const later = await answer(root, second!, Promise.resolve(ending(10)), prompt);
    expect(later.additionalContext).toContain("LONG lll");
  });

  it("carries every rule it records as delivered, beside rules that are read late", async () => {
    const root = await repository();
    await answer(root, "session-1", Promise.resolve(null));
    const { additionalContext: base } = await answer(root, "session-1", Promise.resolve(null));
    const late = (rules: LoadedEveryReplyEnding) =>
      new Promise<LoadedEveryReplyEnding>((resolve) => setTimeout(() => resolve(rules), 1_000));
    const rules = ending(LIMIT - base.length - 2);
    const full = await answer(root, "session-2", late(rules));
    expect(full.additionalContext.length).toBeLessThanOrEqual(LIMIT);
    expect(full.additionalContext.endsWith(rules.text)).toBe(true);
    expect(full.additionalContext).not.toContain("Respond in Korean.");
    const next = await answer(root, "session-2", late(ending(10)));
    expect(next.additionalContext).toContain("Respond in Korean.");
  });

  it("leaves out rules that come after the wait, since nothing made room for them", async () => {
    const root = await repository();
    const rules = ending(100);
    let read: (rules: LoadedEveryReplyEnding) => void = () => undefined;
    const reading = new Promise<LoadedEveryReplyEnding>((resolve) => (read = resolve));
    preparing.mockImplementationOnce(async (input) => {
      const prepared = await prepare(input);
      setTimeout(() => read(rules), EVERY_REPLY_ENDING_BUDGET_MS + 300);
      return prepared;
    });
    const said = await answer(root, "session-1", reading);
    expect(said.additionalContext).toContain("Respond in Korean.");
    expect(said.additionalContext).not.toContain(rules.text);
    expect(said.everyReply).toBeUndefined();
  });

  it("brings rules once when the same prompt brings memory", async () => {
    const root = await repository(21);
    const { prompt } = await agentWithMemory(root);
    const [first] = sessions;
    const said = await answer(root, first!, Promise.resolve(ending(10)), prompt);
    expect(said.additionalContext).toContain("Respond in Korean.");
    expect(said.additionalContext).toContain("SHORT words.");
    const next = await answer(root, first!, Promise.resolve(ending(10)), prompt);
    expect(next.additionalContext).not.toContain("Respond in Korean.");
    expect(next.additionalContext).not.toContain("SHORT words.");
  });

  it("counts rules that are read while the context is still prepared", async () => {
    const root = await repository(21);
    const { prompt } = await agentWithMemory(root);
    const [first, second] = sessions;
    // Without rules of its own to carry, the prompt chooses its memory as soon as it was read.
    for (const session of [first!, second!])
      await tool(root, "Bash", { command: "ls" }, { session_id: session });
    const whole = await answer(root, first!, Promise.resolve(null), prompt);
    const rules = ending(LIMIT - whole.additionalContext.length + 98);
    const reading = new Promise<LoadedEveryReplyEnding>((resolve) =>
      setTimeout(() => resolve(rules), 700),
    );
    preparing.mockImplementationOnce(async (input) => {
      const [prepared] = await Promise.all([prepare(input), reading]);
      return prepared;
    });
    const { additionalContext } = await answer(root, second!, reading, prompt);
    expect(additionalContext).toContain("SHORT words.");
    expect(additionalContext).not.toContain("LONG");
    expect(additionalContext.length).toBeLessThanOrEqual(LIMIT);
  });

  it("chooses memory beside the preparation where the longest context leaves it room", async () => {
    const root = await repository(21);
    const { prompt } = await agentWithMemory(root);
    // Once a tool hook ran, the prompt carries no rules that would wait for the preparation.
    await tool(root, "Bash", { command: "ls" }, { session_id: sessions[2]! });
    preparing.mockImplementationOnce(async (input) => {
      await vi.waitFor(async () => expect(await deliveries(root)).not.toEqual(before), 5_000);
      return prepare(input);
    });
    const before = await deliveries(root);
    const { additionalContext } = await answer(
      root,
      sessions[2]!,
      Promise.resolve(ending(10)),
      prompt,
    );
    expect(additionalContext).toContain("LONG lll");
  });

  it("brings the owner's rules at a first prompt only as far as they fit", async () => {
    const root = await repository();
    await answer(root, "session-1", Promise.resolve(null));
    const { additionalContext: base } = await answer(root, "session-1", Promise.resolve(null));
    const rules = ending(LIMIT - base.length - 2);
    const full = await answer(root, "session-2", Promise.resolve(rules));
    expect(full.additionalContext.length).toBeLessThanOrEqual(LIMIT);
    expect(full.additionalContext.endsWith(rules.text)).toBe(true);
    expect(full.additionalContext).not.toContain("Respond in Korean.");
    const next = await answer(root, "session-2", Promise.resolve(ending(10)));
    expect(next.additionalContext).toContain("Respond in Korean.");
  });

  it("names no old message as shown, and no workstream as delivered, that the answer lacks", async () => {
    const root = await repository();
    const agentId = `agt_${"e".repeat(24)}`;
    const [session] = sessions;
    await launch(session!, agentId);
    const message = {
      ...{ id: "old-1", workspaceId: `wsp_${"d".repeat(24)}`, agentId, from: "Orin" },
      ...{ role: "Reviewer", sentAt: "2026-12-02T00:00:00.000Z", found: null, count: 1 },
      ...{ text: "OLD ".padEnd(3_000, "o"), shownAt: null },
    };
    await writePrivateJsonFile(oldRoomMessagesPath(), { schemaVersion: 1, messages: [message] });
    const workstream = {
      ...{ workstreamId: "ws", revision: 1, snapshotHash: "sha256:x", scope: "full" as const },
      ...{ deliveredByteCount: 4, context: "WORK" },
    };
    preparing.mockImplementation(async (input) => ({ ...(await prepare(input)), workstream }));
    try {
      const roomy = await answer(root, session!, Promise.resolve(ending(10)));
      expect(roomy).toMatchObject({ oldMessages: { ids: ["old-1"] }, workstream });
      const full = await answer(root, session!, Promise.resolve(ending(LIMIT - 1_000)));
      expect(full.additionalContext).toContain("messages held for you before work records");
      expect(full.additionalContext).toContain("Lervo context cut here for room");
      expect(full.oldMessages).toBeUndefined();
      expect(full.workstream).toBeNull();
    } finally {
      preparing.mockImplementation(prepare);
    }
  });

  it("tells of an ended command at the next prompt with room, and names it until then", async () => {
    const root = await repository();
    const [session] = sessions;
    await launch(session!);
    await answer(root, session!, Promise.resolve(null));
    // The first answer in a checkout can carry lines that a later one does not.
    const { additionalContext: base } = await answer(root, session!, Promise.resolve(null));
    const program = "P".repeat(200);
    const command = { program, bytes: 2 ** 33, limitBytes: 2 ** 32, ended: true };
    expect(await recordOutgrownCommand(session!, command, () => new Date())).toEqual({
      status: "recorded",
    });
    const full = await answer(root, session!, Promise.resolve(ending(LIMIT - base.length - 400)));
    expect(full.additionalContext).not.toContain("command_outgrew_memory");
    expect(full.additionalContext).toContain("why Lervo ended a command of this session");
    expect(full.additionalContext.length).toBeLessThanOrEqual(LIMIT);
    await full.contextShown!();
    const next = await answer(root, session!, Promise.resolve(ending(10)));
    expect(next.additionalContext).toContain("command_outgrew_memory");
    await next.contextShown!();
    const last = await answer(root, session!, Promise.resolve(ending(10)));
    expect(last.additionalContext).not.toContain("command_outgrew_memory");
  });

  it("leaves what a prompt is told once to the prompt after a provider's notice (ADR-1112)", async () => {
    const root = await repository(21);
    const { prompt } = await agentWithMemory(root);
    const [session] = sessions;
    await tool(root, "Bash", { command: "ls" }, { session_id: session });
    const command = { program: "tsc", bytes: 2 ** 33, limitBytes: 2 ** 32, ended: true };
    expect(await recordOutgrownCommand(session!, command, () => new Date())).toEqual({
      status: "recorded",
    });
    const before = await deliveries(root);
    const rules = ending(10);
    const notice = `<task-notification>\n<summary>${prompt}</summary>\n</task-notification>`;
    // What the preparation found is not in the answer, so the turn's record must not name it.
    const found = {
      workstream: { workstreamId: "wst_1", revision: 3, title: "The plan" },
      selectedPointers: [{ path: "docs/a.md", contentHash: `sha256:${"a".repeat(64)}` }],
      selection: { disposition: "selected", selectedCount: 1 },
    };
    preparing.mockImplementationOnce(async (input) => Object.assign(await prepare(input), found));
    const told = await answer(root, session!, Promise.resolve(rules), notice);
    expect(told.additionalContext).toBe(rules.text);
    expect(told).toMatchObject({
      workstream: null,
      selectedPointers: [],
      selection: { disposition: "no_candidates", selectedCount: 0 },
      everyReply: rules,
    });
    expect(told.oldMessages).toBeUndefined();
    // The turn it opens still knows where its deliveries start.
    expect(told.knowledgeSeqAtPrompt).toBeTypeOf("number");
    await told.contextShown!();
    expect(await deliveries(root)).toEqual(before);
    const next = await answer(root, session!, Promise.resolve(rules), prompt);
    expect(next.additionalContext).toContain("SHORT words.");
    expect(next.additionalContext).toContain("command_outgrew_memory");
  });

  it("tells with a provider's notice what only the session's newest ended turn holds (ADR-1112)", async () => {
    const root = await repository();
    await tool(root, "Bash", { command: "ls" }, { session_id: sessions[0] });
    const found = {
      governance: { session: "s", pendingAt: "2026-12-29T00:00:00.000Z", line: "CHECK line." },
      unlinkedDocuments: { line: "UNLINKED line.", listed: [] },
      summaryChange: "SUMMARY line.",
    };
    preparing.mockImplementationOnce(async (input) => Object.assign(await prepare(input), found));
    const rules = ending(10);
    const notice = "<task-notification>\n<summary>done</summary>\n</task-notification>";
    const told = await answer(root, sessions[0]!, Promise.resolve(rules), notice);
    expect(told.additionalContext).toBe(
      `CHECK line.\n\nUNLINKED line.\n\nSUMMARY line.\n\n${rules.text}`,
    );
    // The first two stay named, so they are marked as told once the answer went out.
    expect(told).toMatchObject(found);
  });

  it("bounds nothing for a provider whose limit is not known", async () => {
    const root = await repository();
    const rules = ending(LIMIT);
    const { additionalContext } = await answer(
      root,
      "session-1",
      Promise.resolve(rules),
      "Go on.",
      "codex",
    );
    expect(additionalContext.endsWith(rules.text)).toBe(true);
    expect(additionalContext).not.toContain("Left out of this answer");
  });
});
