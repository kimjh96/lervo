// pli_54d25086: the rules and the memory a prompt's answer carries are marked as delivered only as
// that answer goes out, so an answer nobody got is followed by one that carries them again.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { keepKnowledgeStores } from "@lervo/project-storage";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { runAgentMemoryCommand } from "../src/agent-memory-command.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import {
  newTerminalIdentifier,
  terminalProviderSessionDigest,
} from "../src/terminal-event-coordinates.js";
import { terminalContextEnvironment } from "../src/terminal-context-request.js";
import { servedTerminalContextRun } from "../src/terminal-context-serve.js";
import type { LoadedEveryReplyEnding } from "../src/terminal-every-reply-rules.js";
import { prepareAndRecordTerminalPrompt } from "../src/terminal-prompt-hook.js";
import { markPromptDelivered } from "../src/terminal-prompt-shown.js";
import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  withDeliveryChanges,
} from "../src/terminal-knowledge-session.js";
import type { PreparedTerminalPromptContext } from "../src/terminal-prompt-context.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { recordPreparedTerminalContext } from "../src/terminal-turn-observation.js";
import { io, repository } from "./knowledge-delivery-fixture.js";

/** What the context server holds open from one hook to the next. */
const stores = keepKnowledgeStores();
afterAll(() => stores.close());

// The turn's record can be made to fail, as it does when the hook's time is over.
vi.mock("../src/terminal-turn-observation.js", async (original) => {
  const actual = await original<typeof import("../src/terminal-turn-observation.js")>();
  return {
    ...actual,
    recordPreparedTerminalContext: vi.fn(actual.recordPreparedTerminalContext),
  };
});

const CONVERSATION = `wsp_${"d".repeat(24)}`;
const SESSION = "11111111-4a1c-4c2e-9f3a-1d2e3f4a5b6c";
const ASK = "What does layout/short say?";
const ENDING: LoadedEveryReplyEnding = { text: "RULES", ruleForms: [], fullRules: [], version: 1 };

beforeEach(() => {
  for (const name of ["LERVO_CONVERSATION_ID", "CLAUDE_CODE_SESSION_ID"]) vi.stubEnv(name, "");
  return () => vi.unstubAllEnvs();
});

/** A checkout with an owner rule for every action, and an agent's session that keeps a decision. */
async function checkoutWithMemory(): Promise<string> {
  const root = await repository(21);
  const hired = io(root);
  const hire = ["hire", "--role", "developer", "--write", "--json"];
  expect(await runAgentCommand(hire, hired.value)).toBe(0);
  const { agentId } = JSON.parse(hired.stdout.join("")) as { agentId: string };
  await recordHostedLaunch(hostedLaunchRecordsPath(), {
    schemaVersion: 1,
    workspaceId: CONVERSATION,
    sessionId: SESSION,
    provider: "claude",
    projectId: "prj_promptmarks001",
    branch: "lervo/prompt-marks",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date().toISOString(),
    agentId,
  });
  const kept = io(root);
  const record = ["record", "--kind", "decision", "--subject", "layout/short"];
  const code = await runAgentMemoryCommand(
    [...record, "--text", "SHORT words.", "--path", "apps/"],
    kept.value,
    {
      LERVO_AGENT_ID: agentId,
      LERVO_CONVERSATION_ID: CONVERSATION,
      LERVO_USER_STATE_DIRECTORY: process.env.LERVO_USER_STATE_DIRECTORY!,
      CLAUDE_CODE_SESSION_ID: SESSION,
    },
  );
  expect(code, kept.stderr.join("")).toBe(0);
  return root;
}

type PromptHook = Parameters<typeof prepareAndRecordTerminalPrompt>[0];

async function ask(root: string, options: Partial<PromptHook> = {}): Promise<string> {
  return prepareAndRecordTerminalPrompt({
    root,
    executionRoot: root,
    prompt: ASK,
    provider: "claude",
    providerSessionId: SESSION,
    transcriptPath: undefined,
    workspaceBinding: null,
    timing: new DisabledTerminalStageObservation(),
    observationId: newTerminalIdentifier("tobs"),
    environment: process.env,
    coordinates: {
      runId: "run_unmanaged_marks",
      sessionId: "ses_unmanaged_marks",
      providerSessionDigest: terminalProviderSessionDigest("claude", SESSION),
      providerTurnDigest: null,
    },
    contractId: "lervo_terminal_hooks_v2",
    occurredAt: new Date().toISOString(),
    deadlineMs: performance.now() + 15_000,
    everyReply: Promise.resolve(ENDING),
    stderr: () => undefined,
    ...options,
  });
}

/** Whether an answer carries the owner's rule for every action, and the agent's decision. */
const carried = (answer: string) => ({
  rule: answer.includes("Respond in Korean."),
  memory: answer.includes("SHORT words."),
});
const BOTH = { rule: true, memory: true };
const NEITHER = { rule: false, memory: false };

describe("what a prompt's answer carried, at the next prompt", () => {
  it("does not come again once the hook's own process answered", async () => {
    const root = await checkoutWithMemory();
    expect(carried(await ask(root))).toEqual(BOTH);
    expect(carried(await ask(root))).toEqual(NEITHER);
  });

  it("does not come again with a second notice of the provider's own, nor at the prompt after", async () => {
    const root = await checkoutWithMemory();
    const notice = "<task-notification>\n<summary>done</summary>\n</task-notification>";
    const ruleOnly = { rule: true, memory: false };
    expect(carried(await ask(root, { prompt: notice }))).toEqual(ruleOnly);
    expect(carried(await ask(root, { prompt: notice }))).toEqual(NEITHER);
    expect(carried(await ask(root))).toEqual({ rule: false, memory: true });
  });

  it("does not come again once a server answered a hook that waits", async () => {
    const root = await checkoutWithMemory();
    const answers: string[] = [];
    const server = { deliver: (text: string) => void answers.push(text), awaited: () => true };
    await ask(root, server);
    await ask(root, server);
    expect(answers.map(carried)).toEqual([BOTH, NEITHER]);
  });

  it("comes again, once, after an answer that failed before it went out", async () => {
    const root = await checkoutWithMemory();
    vi.mocked(recordPreparedTerminalContext).mockRejectedValueOnce(new Error("no time left"));
    await expect(ask(root)).rejects.toThrow("no time left");
    expect(carried(await ask(root))).toEqual(BOTH);
    expect(carried(await ask(root))).toEqual(NEITHER);
  });

  it("comes again, once, after an answer whose hook had ended", async () => {
    const root = await checkoutWithMemory();
    // The hook that asked was ended while its answer was prepared.
    await ask(root, { deliver: () => undefined, awaited: () => false });
    expect(carried(await ask(root))).toEqual(BOTH);
    expect(carried(await ask(root))).toEqual(NEITHER);
  });

  it("comes again, once, after an answer past its deadline", async () => {
    const root = await checkoutWithMemory();
    // The rules that end it are read late, so the answer is put together after the deadline.
    const late = new Promise<LoadedEveryReplyEnding>((done) =>
      setTimeout(() => done(ENDING), 1_400),
    );
    const deadlineMs = performance.now() + 1_200;
    await ask(root, { deliver: () => undefined, deadlineMs, everyReply: late }).catch(() => "");
    expect(carried(await ask(root))).toEqual(BOTH);
    expect(carried(await ask(root))).toEqual(NEITHER);
  });
});

describe("a prompt's marks beside another prompt of the session", () => {
  it("keep what the other marked while this one was prepared", async () => {
    const root = await checkoutWithMemory();
    const inner: string[] = [];
    const { recordPreparedTerminalContext: record } = await vi.importActual<
      typeof import("../src/terminal-turn-observation.js")
    >("../src/terminal-turn-observation.js");
    vi.mocked(recordPreparedTerminalContext).mockImplementationOnce(async (...input) => {
      inner.push(await ask(root));
      return record(...input);
    });
    // Only the inner prompt asks for the memory's subject.
    expect(carried(await ask(root, { prompt: "Go on." }))).toEqual({ rule: true, memory: false });
    expect(inner.map(carried)).toEqual([BOTH]);
    expect(carried(await ask(root))).toEqual(NEITHER);
  });

  it("change only what their own answer changed", () => {
    const empty = EMPTY_TERMINAL_KNOWLEDGE_SESSION;
    const before = { ...empty, delivered: { gone: "a", held: "b" }, replayFailureTold: "read" };
    const after = { ...empty, delivered: { held: "b", mine: "c" }, writtenPaths: ["mine.ts"] };
    const current = {
      ...before,
      delivered: { gone: "a", held: "newer", other: "d" },
      preToolHookObservedAt: "2026-12-29T00:00:00.000Z",
    };
    expect(withDeliveryChanges(current, { before, after })).toEqual({
      ...empty,
      delivered: { held: "newer", other: "d", mine: "c" },
      writtenPaths: ["mine.ts"],
      preToolHookObservedAt: "2026-12-29T00:00:00.000Z",
    });
  });

  it("are written before a served answer leaves", async () => {
    const root = await checkoutWithMemory();
    const states = resolve(root, ".lervo/state/terminal-integration/knowledge-delivery");
    const held: string[] = [];
    const deliver = () =>
      void held.push(
        ...readdirSync(states).map((name) => readFileSync(`${states}/${name}`, "utf8")),
      );
    await ask(root, { deliver, awaited: () => true });
    expect(held.join("")).toContain('"rule_');
    expect(held.join("")).toContain('"memory_');
  });
});

describe("a prompt's hook the context server runs", () => {
  /** One prompt as the server runs it, for a hook process that still waits or has ended. */
  async function serve(root: string, waits: boolean): Promise<string> {
    const answer = await servedTerminalContextRun(resolve(root, "no-store"), stores)(
      {
        version: 1,
        kind: "prompt",
        runtime: `sha256:${"a".repeat(64)}`,
        cwd: root,
        args: ["--provider", "claude", "--contract", "2"],
        environment: terminalContextEnvironment(process.env),
        elapsed: 0,
        input: JSON.stringify({
          session_id: SESSION,
          cwd: root,
          hook_event_name: "UserPromptSubmit",
          prompt: ASK,
        }),
      },
      () => waits,
    );
    await answer.drain?.();
    return answer.stdout;
  }

  it("brings them again, once, after a hook that had ended", async () => {
    const root = await checkoutWithMemory();
    await serve(root, false);
    expect(carried(await serve(root, true))).toEqual(BOTH);
    expect(carried(await serve(root, true))).toEqual(NEITHER);
  });
});

describe("the mark of an answer that goes out", () => {
  const going = (markDelivered: () => Promise<void>) =>
    ({ markDelivered }) as Partial<PreparedTerminalPromptContext> as PreparedTerminalPromptContext;

  it("is written in time for a hook that waits, and in no other case", async () => {
    const mark = vi.fn(async () => undefined);
    const stderr = vi.fn();
    const inTime = performance.now() + 15_000;
    await markPromptDelivered(going(mark), { deadlineMs: 0, awaited: () => true, stderr });
    await markPromptDelivered(going(mark), { deadlineMs: inTime, awaited: () => false, stderr });
    expect(mark).not.toHaveBeenCalled();
    await markPromptDelivered(going(mark), { deadlineMs: inTime, awaited: () => true, stderr });
    expect(mark).toHaveBeenCalledOnce();
    expect(stderr).not.toHaveBeenCalled();
  });

  it("says what a mark that could not be written means", async () => {
    const said: string[] = [];
    await markPromptDelivered(
      going(async () => {
        throw new Error("no space");
      }),
      {
        deadlineMs: performance.now() + 15_000,
        awaited: () => true,
        stderr: (message) => said.push(message),
      },
    );
    expect(said.join("")).toContain("prompt_mark_not_recorded (rules_and_memory");
    expect(said.join("")).toContain("carried rules and memory");
  });
});
