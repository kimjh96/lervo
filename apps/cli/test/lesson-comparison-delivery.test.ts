import { appendFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { sha256 } from "@lervo/repository-knowledge";
import {
  readLessonComparisonTurns,
  writeLessonComparisonTrial,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import {
  comparisonWithinHook,
  LESSON_COMPARISON_REQUEST,
  lessonComparisonKinds,
} from "../src/lesson-comparison-delivery.js";
import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  writeTerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import { openTerminalTurn } from "../src/terminal-open-turns.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { storeRepository } from "./knowledge-store-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const now = new Date("2026-12-24T09:00:00.000Z");
const session = { provider: "claude" as const, providerSessionId: "session-1" };
const LESSON = `memory_${"a".repeat(24)}`;
const STATE = ".lervo/state/knowledge/lesson-comparison";
/** A turn the trial `trial-1` puts in each arm. */
const TURNS = { compare: "evt_turn0000", control: "evt_turn0001" };

interface Setting {
  arm?: keyof typeof TURNS | null;
  delivered?: Record<string, string>;
  endsAt?: string | null;
}

/** Puts a trial, the session's delivered lessons, and its open turn in `root`. */
async function setUp(
  root: string,
  {
    arm = "compare",
    delivered = { [LESSON]: `sha256:${"b".repeat(64)}` },
    endsAt = "2026-12-25T09:00:00.000Z",
  }: Setting = {},
) {
  if (endsAt !== null)
    await writeLessonComparisonTrial(root, {
      id: "trial-1",
      startedAt: "2026-12-24T08:00:00.000Z",
      endsAt,
    });
  await writeTerminalKnowledgeSession(root, session.provider, session.providerSessionId, {
    ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
    delivered,
  });
  if (arm !== null)
    await openTerminalTurn(root, {
      provider: session.provider,
      providerSessionDigest: sha256(`${session.provider}\0${session.providerSessionId}`),
      providerTurnDigest: null,
      contextEventId: TURNS[arm],
      openedAt: now.toISOString(),
    });
}

async function repository(setting: Setting = {}) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lesson-comparison-hook-"));
  roots.push(root);
  await setUp(root, setting);
  const input = {
    ...session,
    evidenceRoot: root,
    agentId: "agt_1",
    transcriptPath: resolve(root, "session.jsonl"),
    toolUseId: "toolu_1",
    toolName: "Bash",
    toolInput: { command: "git commit -m x" },
    kinds: ["commit"],
    callMessages: claudeKnowledge.callMessages,
    now,
  };
  return { root, input };
}
const readTrial = (root: string) => readLessonComparisonTurns(root, "trial-1");
const turnsOf = async (root: string) => (await readTrial(root)).turns;
/** The line Claude Code writes for one tool call of the model message `message`. */
const callLine = (message: string, toolUseId: string) =>
  `${JSON.stringify({ type: "assistant", message: { id: message, content: [{ type: "tool_use", id: toolUseId }] } })}\n`;

const HELD = { request: LESSON_COMPARISON_REQUEST, answerRefused: null };

describe("a tool call compared with the agent's lessons (ADR-0928)", () => {
  it("refuses a consequential call once, and lets it run when sent again", async () => {
    const { root, input } = await repository();
    expect(await comparisonWithinHook(input, () => true)).toEqual(HELD);
    expect((await comparisonWithinHook(input, () => true)).request).toBeNull();
    expect(await turnsOf(root)).toMatchObject([
      { arm: "compare", lessons: 1, calls: 2, holds: [{ state: "sent_same" }] },
    ]);
  });

  /** Another commit than the held one, sent as `toolu_2`. */
  const changed = <T extends object>(input: T) => ({
    ...input,
    toolUseId: "toolu_2",
    toolInput: { command: "git commit -m y" },
  });

  it("holds both of two steps drafted in one message, whose lines come after their hooks", async () => {
    const { root, input } = await repository();
    expect(await comparisonWithinHook(input, () => true)).toEqual(HELD);
    const second = comparisonWithinHook(changed(input), () => true);
    await appendFile(
      input.transcriptPath,
      callLine("msg_1", "toolu_1") + callLine("msg_1", "toolu_2"),
    );
    expect(await second).toEqual(HELD);
    expect(await turnsOf(root)).toMatchObject([
      { holds: [{ state: "waiting" }, { state: "waiting" }] },
    ]);
  });

  it("lets a step of a later message run in the held one's place", async () => {
    const { root, input } = await repository();
    await comparisonWithinHook(input, () => true);
    await appendFile(
      input.transcriptPath,
      callLine("msg_1", "toolu_1") + callLine("msg_2", "toolu_2"),
    );
    expect((await comparisonWithinHook(changed(input), () => true)).request).toBeNull();
    expect(await turnsOf(root)).toMatchObject([{ holds: [{ state: "sent_changed" }] }]);
  });

  it.each<[string, string, boolean]>([
    ["its line does not come", callLine("msg_1", "toolu_1"), true],
    ["the held call's line is not in the part read", callLine("msg_2", "toolu_2"), true],
    ["the provider's transcript does not tell", "", false],
  ])("lets a changed step run as unclear when %s", async (_name, lines, tells) => {
    const { root, input } = await repository();
    await comparisonWithinHook(input, () => true);
    await appendFile(input.transcriptPath, lines);
    const next = { ...changed(input), ...(tells ? {} : { callMessages: undefined }) };
    expect((await comparisonWithinHook(next, () => true)).request).toBeNull();
    expect(await turnsOf(root)).toMatchObject([{ holds: [{ state: "unclear" }] }]);
  });

  it("only counts the call in a control turn", async () => {
    const { root, input } = await repository({ arm: "control" });
    expect((await comparisonWithinHook(input, () => true)).request).toBeNull();
    expect(await turnsOf(root)).toMatchObject([{ arm: "control", calls: 1, holds: [] }]);
  });

  it.each<[string, Setting]>([
    ["no trial was started", { endsAt: null }],
    ["the trial ended", { endsAt: now.toISOString() }],
    ["the session holds no lesson", { delivered: {} }],
    ["it holds a lesson by its subject alone", { delivered: { [LESSON]: "subject:sha256:b" } }],
  ])("records and refuses nothing when %s", async (_name, setting) => {
    const { root, input } = await repository(setting);
    expect((await comparisonWithinHook(input, () => true)).request).toBeNull();
    expect(await turnsOf(root)).toEqual([]);
  });

  it("lets a call run whose turn it cannot name, and counts it outside both arms", async () => {
    const { root, input } = await repository({ arm: null });
    expect((await comparisonWithinHook(input, () => true)).request).toBeNull();
    expect(await readTrial(root)).toMatchObject({ turns: [], outside: { unnamedTurn: 1 } });
  });

  it("does not look at a call of no covered kind", async () => {
    const { root, input } = await repository();
    expect((await comparisonWithinHook({ ...input, kinds: [] }, () => true)).request).toBeNull();
    expect(await readdir(resolve(root, STATE))).toEqual(["trial.json"]);
  });

  it("takes the hold back when the hook answered without it", async () => {
    const { root, input } = await repository();
    // The hook still waits when the turn is read and changed, and no longer when it answers.
    let asked = 0;
    expect((await comparisonWithinHook(input, () => (asked += 1) <= 2)).request).toBeNull();
    expect(await turnsOf(root)).toMatchObject([{ holds: [] }]);
    expect(await comparisonWithinHook(input, () => true)).toEqual(HELD);
  });

  it("covers each consequential action and a work record's move", () => {
    const commit = { kind: "action" as const, action: "commit" as const };
    expect(lessonComparisonKinds([commit, commit, { kind: "read", paths: [] }], true)).toEqual([
      "commit",
      "work",
    ]);
    expect(lessonComparisonKinds([{ kind: "write", paths: ["a"] }], false)).toEqual([]);
  });
});

describe("the pre-tool hook during a trial", () => {
  const configured = process.env.LERVO_USER_STATE_DIRECTORY;
  afterEach(() => {
    if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
    else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  });

  /** A session of one agent, whose every tool call runs its hook. */
  async function agentSession(arm: keyof typeof TURNS) {
    const state = await mkdtemp(resolve(tmpdir(), "lervo-lesson-comparison-state-"));
    roots.push(state);
    process.env.LERVO_USER_STATE_DIRECTORY = state;
    const checkout = await storeRepository(roots);
    await setUp(checkout, { arm });
    await recordHostedLaunch(hostedLaunchRecordsPath(), {
      schemaVersion: 1,
      workspaceId: `wsp_${"e".repeat(24)}`,
      sessionId: session.providerSessionId,
      provider: session.provider,
      projectId: "prj_store_fixture",
      branch: "main",
      conversationMode: "native",
      argumentDigest: `sha256:${"0".repeat(64)}`,
      settingsDigest: null,
      mcpConfigDigest: null,
      preparedAt: now.toISOString(),
      agentId: `agt_${"b".repeat(24)}`,
    });
    const toolCall = async (command: string, subagentId?: string) => {
      const out: string[] = [];
      await answerKnowledgeHook(
        {
          event: "PreToolUse",
          providerSessionId: session.providerSessionId,
          transcriptPath: resolve(checkout, "session.jsonl"),
          toolName: "Bash",
          toolInput: { command },
          toolUseId: "toolu_1",
          workingDirectory: checkout,
          ...(subagentId === undefined ? {} : { subagentId }),
        },
        session.provider,
        { cwd: checkout, stdout: (line) => out.push(line) },
        now,
      );
      return out.join("");
    };
    return { checkout, toolCall };
  }

  it("denies a work record's move once in a compared turn, and never a read", async () => {
    const { toolCall } = await agentSession("compare");
    expect(await toolCall("lervo work list")).not.toContain("ADR-0928");
    const denied = await toolCall("lervo work done pli_1");
    expect(denied).toContain('"permissionDecision":"deny"');
    expect(denied).toContain(LESSON_COMPARISON_REQUEST);
    expect(await toolCall("lervo work done pli_1")).not.toContain("ADR-0928");
  });

  it("leaves a control turn and a subagent's call alone", async () => {
    const control = await agentSession("control");
    expect(await control.toolCall("lervo work done pli_1")).not.toContain("ADR-0928");
    expect(await turnsOf(control.checkout)).toHaveLength(1);
    const compared = await agentSession("compare");
    expect(await compared.toolCall("lervo work done pli_1", "sub-1")).not.toContain("ADR-0928");
    expect(await turnsOf(compared.checkout)).toEqual([]);
  });
});
