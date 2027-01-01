// ADR-0941: a subagent works in a context of its own, so what its session was told is not what it
// was told. Each context has its own delivered set, start, and turn-end count, and neither changes
// the other's.
import {
  appendFile,
  chmod,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { describe, expect, it, vi } from "vitest";

import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { checkKnowledgeAction } from "../src/knowledge-gate-check.js";
import { readSessionCheckpoints } from "../src/session-checkpoint.js";
import { writeSessionPromptEvidence } from "../src/session-prompt-evidence.js";
import {
  terminalContextEpochOffset,
  writeTerminalContextEpoch,
} from "../src/terminal-context-epoch.js";
import { observeTerminalKnowledgeDeliveries } from "../src/terminal-knowledge-observation.js";
import { listPendingKnowledgeObservations } from "../src/terminal-knowledge-pending-observations.js";
import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  knowledgeDeliveryStateDirectory,
  knowledgeSubagentKey,
  readTerminalKnowledgeSession,
  subagentKnowledgeKeys,
  writeTerminalKnowledgeSession,
  type TerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import { loadRepositoryRuleSet } from "../src/terminal-repository-rule-set.js";
import { takeRulePartEvidence, writeRulePartEvidence } from "../src/terminal-rule-part-evidence.js";
import { promptKnowledge } from "../src/terminal-session-knowledge.js";
import { endTurnRuleChecksAtStop } from "../src/terminal-turn-rules-stop.js";
import { resultRecord, transcript } from "./claude-transcript-fixture.js";
import {
  afterFixtureCommit,
  commitFile,
  commitRule,
  deliveries,
  hook,
  pathRule,
  repository,
  required,
  sessionStart,
  sideCheckout,
  storeEvents,
  tool,
} from "./knowledge-delivery-fixture.js";

const sub = { agent_id: "sub-1" };
const since = new Date(Date.now() - 1_000).toISOString();

const state = (root: string, subagent: string | null = null) =>
  readTerminalKnowledgeSession(
    root,
    "claude",
    "session-1",
    subagent === null ? null : knowledgeSubagentKey(subagent),
  );
const keep = (
  root: string,
  subagent: string | null,
  fields: Partial<TerminalKnowledgeSession> = {},
) =>
  writeTerminalKnowledgeSession(
    root,
    "claude",
    "session-1",
    { ...EMPTY_TERMINAL_KNOWLEDGE_SESSION, preToolHookObservedAt: since, ...fields },
    new Date(),
    subagent === null ? null : knowledgeSubagentKey(subagent),
  );

/** Reads the path rule's file, and returns the context the hook added. */
const read = async (root: string, extra: Record<string, unknown> = {}) =>
  (await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") }, extra)).hookSpecificOutput
    ?.additionalContext ?? "";

const whole = (ruleId: string) => `Owner rule ${ruleId}:`;

async function requiredHash(root: string): Promise<string> {
  const { set } = await loadRepositoryRuleSet({
    evidenceRoot: root,
    executionRoot: root,
    hook: "test",
    now: new Date(),
  });
  return set!.rules.find((rule) => rule.ruleId === required)!.contentHash;
}

describe("a subagent's tool calls (ADR-0941)", () => {
  it("bring each context the rules it lacks, once, and leave the others' sets alone", async () => {
    const root = await repository();
    expect(await read(root)).toContain(whole(pathRule));
    const session = await state(root);

    const first = await read(root, sub);
    expect(first).toContain(whole(pathRule));
    expect(first).toContain(whole(required));
    expect(await state(root)).toEqual(session);
    expect(await read(root, sub)).not.toContain("Owner rule");
    expect(await read(root, { agent_id: "sub-2" })).toContain(whole(pathRule));

    // The other way round: what a subagent received is not held by the session.
    expect((await state(root, "sub-1")).delivered[commitRule]).toBeUndefined();
    const commit = { command: "git commit -m x" };
    await tool(root, "Bash", commit, sub);
    expect((await state(root, "sub-1")).delivered[commitRule]).toBeDefined();
    expect((await state(root)).delivered[commitRule]).toBeUndefined();
  });

  it("count nothing the launch or a start's parts gave the session, and leave that evidence", async () => {
    const root = await repository();
    const contentHash = await requiredHash(root);
    const launchId = `lch_${"a".repeat(24)}`;
    vi.stubEnv("LERVO_LAUNCH_ID", launchId);
    const evidence = { evidenceRoot: root, provider: "claude", providerSessionId: "session-1" };
    await writeSessionPromptEvidence({
      ...evidence,
      launchId,
      rules: [{ ruleId: required, contentHash }],
      instructionsDigest: "sha256:none",
      now: new Date(),
    });
    await writeTerminalContextEpoch(root, "session-1", {
      schemaVersion: 3,
      epochId: `tepoch_${"a".repeat(24)}`,
      provider: "claude",
      cause: "startup",
      startedAt: since,
      transcriptOffset: 7,
    });
    const part = {
      evidenceRoot: root,
      provider: "claude" as const,
      providerSessionId: "session-1",
      transcriptOffset: 7,
    };
    await writeRulePartEvidence({
      ...part,
      part: 1,
      rules: [{ ruleId: required, contentHash, named: false }],
      now: new Date(),
    });
    try {
      expect(await read(root, sub)).toContain(whole(required));
      expect(await takeRulePartEvidence({ ...part, now: new Date() })).toHaveLength(1);
      // The session's own context has the launch's system prompt.
      expect(await read(root)).not.toContain(whole(required));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keep a commit's look for the context that ran it, whoever calls first", async () => {
    for (const elsewhere of [false, true])
      for (const [committer, other] of [
        [{}, sub],
        [sub, {}],
      ]) {
        const root = await repository(23);
        const place = elsewhere ? await sideCheckout(root) : root;
        await afterFixtureCommit();
        const write = `cd ${place} && node gen.js && git add -A && git commit -m 'feat: x'`;
        const run = async (command: string, by: Record<string, unknown>) =>
          (await tool(root, "Bash", { command }, by)).hookSpecificOutput;
        // The commit's own rule is held once; the command runs with the path rule still unsent.
        expect((await run(write, committer!))?.permissionDecision).toBe("deny");
        expect((await run(write, committer!))?.permissionDecision).not.toBe("deny");
        await commitFile(place, "apps/generated.ts", "export const g = 1;\n");
        const text = async (by: Record<string, unknown>) =>
          (await run("ls", by))?.additionalContext ?? "";
        expect(await text(other!)).not.toContain(whole(pathRule));
        expect(await text(committer!)).toContain(whole(pathRule));
      }
  });

  it("send again in that context what its own transcript never showed", async () => {
    const root = await repository();
    const transcriptPath = await transcript();
    const own = resolve(dirname(transcriptPath), "session-1/subagents/agent-sub-1.jsonl");
    await mkdir(dirname(own), { recursive: true });
    await writeFile(own, "");
    await read(root, { transcript_path: transcriptPath, tool_use_id: "toolu_main" });
    await read(root, { ...sub, transcript_path: transcriptPath, tool_use_id: "toolu_sub" });
    const session = await state(root);

    // The subagent's call ended, and its transcript holds no context from the hook.
    await appendFile(own, resultRecord("toolu_sub"));
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
    expect((await state(root, "sub-1")).delivered[pathRule]).toBeUndefined();
    expect(await state(root)).toEqual(session);
  });
});

describe("a Git hook's check, which knows the session and not the context (ADR-0941)", () => {
  const gitHook = (root: string) =>
    checkKnowledgeAction({
      workingDirectory: root,
      action: "commit",
      enforcementPoint: "git_hook",
      environment: {
        LERVO_USER_STATE_DIRECTORY: process.env.LERVO_USER_STATE_DIRECTORY!,
        CLAUDE_CODE_SESSION_ID: "session-1",
      },
      now: new Date(),
    });

  /** The session holds the path rule, whose text then changes to one that names 300 lines. */
  async function changedRule(): Promise<string> {
    const root = await repository();
    await recordHostedLaunch(hostedLaunchRecordsPath(), {
      schemaVersion: 1,
      workspaceId: `wsp_${"e".repeat(24)}`,
      sessionId: "session-1",
      provider: "claude",
      projectId: "prj_knowledgedeliv1",
      branch: "lervo/x",
      conversationMode: "cli",
      argumentDigest: sha256("arguments"),
      settingsDigest: null,
      mcpConfigDigest: null,
      preparedAt: "2026-12-01T08:00:00.000Z",
      agentId: `agt_${"d".repeat(24)}`,
    });
    await sessionStart(root, "startup");
    expect(await read(root)).toContain(whole(pathRule));
    const file = resolve(root, `docs/instructions/generated/${pathRule}.md`);
    const text = await readFile(file, "utf8");
    await writeFile(file, `${text}\nKeep each CLI module under 300 lines.\n`);
    return root;
  }

  it("leaves a change it told while a subagent may have run it for the session's next call", async () => {
    const root = await changedRule();
    await read(root, sub);
    const before = await state(root);
    const held = await gitHook(root);
    expect(held).toMatchObject({ outcome: "held" });
    expect(held.reason).toContain("300 lines");
    expect(await state(root)).toEqual(before);
    expect(await read(root)).toContain("300 lines");
  });

  it("keeps the change as told when the session has no subagent", async () => {
    const root = await changedRule();
    expect((await gitHook(root)).reason).toContain("300 lines");
    expect(await read(root)).not.toContain("300 lines");
  });
});

describe("a start or compaction inside a subagent (ADR-0941)", () => {
  it("empties and fills only that subagent's set, and names no start of the session", async () => {
    // From this schema a delivery names when its context started.
    const root = await repository(31);
    await sessionStart(root, "startup");
    expect((await deliveries(root)).at(-1)).toHaveProperty("contextStartedAt");
    await read(root);
    await read(root, sub);
    const session = await state(root);
    const offset = await terminalContextEpochOffset(root, "claude", "session-1");
    const before = (await deliveries(root)).length;

    const answer = await sessionStart(root, "compact", sub);
    const text = answer.hookSpecificOutput!.additionalContext!;
    expect(text).toContain("publication.language=");
    expect(text).toContain(whole(required));
    expect(text).not.toContain("Lervo base context");
    const own = await state(root, "sub-1");
    expect(own.delivered[pathRule]).toBeUndefined();
    expect(own.delivered[required]).toBeDefined();
    expect(await state(root)).toEqual(session);
    expect(await terminalContextEpochOffset(root, "claude", "session-1")).toBe(offset);

    const [recorded] = (await deliveries(root)).slice(before);
    expect(recorded).toMatchObject({ trigger: "session_start" });
    expect(recorded).not.toHaveProperty("contextStartedAt");
    expect(await read(root, sub)).toContain(whole(pathRule));
  });

  it("is recorded as the subagent's own from schema 34, with its start (ADR-1021)", async () => {
    const root = await repository(34);
    await sessionStart(root, "startup");
    await read(root);
    const session = (await deliveries(root)).at(-1);
    expect(session).toMatchObject({ trigger: "tool_call", subagentDigest: null });
    await read(root, sub);
    expect((await deliveries(root)).at(-1)).toMatchObject({
      trigger: "tool_call",
      subagentDigest: sha256("sub-1"),
    });
    await sessionStart(root, "compact", sub);
    const compacted = (await deliveries(root)).at(-1);
    expect(compacted).toMatchObject({
      trigger: "session_start",
      subagentDigest: sha256("sub-1"),
      contextStartedAt: expect.any(String),
    });
    expect(compacted!.contextStartedAt).not.toBe(session!.contextStartedAt);
  });

  it("waits to be observed in the subagent's own transcript, never in the session's", async () => {
    const root = await repository();
    const transcriptPath = await transcript();
    const own = resolve(dirname(transcriptPath), "session-1/subagents/agent-sub-1.jsonl");
    await mkdir(dirname(own), { recursive: true });
    await writeFile(own, "");
    await sessionStart(root, "compact", { ...sub, transcript_path: transcriptPath });
    // The path may already be the subagent's.
    await sessionStart(root, "compact", { ...sub, transcript_path: own });
    // An ID that names no transcript leaves nothing waiting.
    await sessionStart(root, "compact", { agent_id: "a/b", transcript_path: transcriptPath });
    const { waiting } = await listPendingKnowledgeObservations(root);
    expect(waiting).toHaveLength(2);
    for (const entry of waiting)
      expect(entry).toMatchObject({ subagentId: "sub-1", transcriptPath: own });
  });

  it("answers no rule part, and keeps no checkpoint of the session", async () => {
    const root = await repository();
    const compact = { hook_event_name: "SessionStart", source: "compact" };
    expect(await hook(root, ["--rule-part", "1"], { ...compact, ...sub })).toEqual({});
    expect(
      (await hook(root, ["--rule-part", "1"], compact)).hookSpecificOutput?.additionalContext,
    ).toContain(whole(required));

    const ending = { hook_event_name: "PreCompact", trigger: "auto" };
    expect(await hook(root, [], { ...ending, ...sub })).toEqual({});
    expect(await readSessionCheckpoints()).toHaveLength(0);
    await hook(root, [], ending);
    expect(await readSessionCheckpoints()).toHaveLength(1);
  });
});

describe("what a subagent's commands wrote, at the end of the turn (ADR-0941)", () => {
  const checks = async (root: string) => {
    await observeTerminalKnowledgeDeliveries(root, new Date());
    return storeEvents(root, "knowledge.turn.rules_checked");
  };

  it("is checked at the Stop against what that subagent holds", async () => {
    const root = await repository(23);
    await read(root);
    const session = await state(root);
    await keep(root, "sub-1", { unprovenWrites: { since } });
    await writeFile(resolve(root, "apps/a.ts"), "export const a = 1;\n");
    await endTurnRuleChecksAtStop({
      workingDirectory: root,
      provider: "claude",
      providerSessionId: "session-1",
      now: new Date(),
    });
    expect(await checks(root)).toEqual([
      expect.objectContaining({
        missingRules: [{ itemId: pathRule, reason: "not_received" }],
      }),
    ]);
    expect((await state(root, "sub-1")).unprovenWrites).toBeUndefined();
    expect(await state(root)).toEqual(session);
  });

  it("counts one unchecked write for each context a prompt finds unaccounted for", async () => {
    const root = await repository(23);
    await keep(root, null, { unprovenWrites: { since } });
    await keep(root, "sub-1", { unprovenWrites: { since }, writtenPaths: ["apps/a.ts"] });
    await keep(root, "sub-2", { committedElsewhere: { since, directories: [root] } });
    await keep(root, "sub-3", { delivered: { [pathRule]: "sha256:x" } });
    await promptKnowledge({
      characterLimit: async () => null,
      evidenceRoot: root,
      executionRoot: root,
      provider: "claude",
      providerSessionId: "session-1",
      agentId: null,
      deadline: performance.now() + 10_000,
      now: new Date(),
    });
    expect(await checks(root)).toEqual([expect.objectContaining({ uncheckedWrites: 3 })]);
    const ended = await state(root, "sub-1");
    expect(ended).not.toHaveProperty("unprovenWrites");
    expect(ended).not.toHaveProperty("writtenPaths");
    expect(await state(root, "sub-2")).not.toHaveProperty("committedElsewhere");
    expect((await state(root, "sub-3")).delivered[pathRule]).toBe("sha256:x");
  });
});

it("keeps subagents' states apart from sessions', so many of them drop no session's", async () => {
  const root = await repository();
  await keep(root, null);
  await keep(root, "kept");
  const directory = (await knowledgeDeliveryStateDirectory(root, false))!;
  const old = new Date(Date.now() - 60_000);
  for (const name of await readdir(directory))
    if (name.endsWith(".json")) await utimes(resolve(directory, name), old, old);
  const other = "f".repeat(32);
  for (let index = 0; index < 256; index += 1)
    await writeFile(
      resolve(directory, `${other}-${index.toString(16).padStart(32, "0")}.json`),
      "{}",
    );
  await keep(root, "newest");
  expect((await state(root)).preToolHookObservedAt).toBe(since);
  expect(await subagentKnowledgeKeys(root, "claude", "session-1")).toEqual([
    knowledgeSubagentKey("newest"),
  ]);
  // Past 256 the oldest go until 192 are left, so the next 64 subagents read no file's age.
  expect((await readdir(directory)).filter((name) => name.includes("-"))).toHaveLength(192);
  await keep(root, "one-more");
  expect((await readdir(directory)).filter((name) => name.includes("-"))).toHaveLength(193);
});

it("drops the oldest sessions' states, never the one it just wrote", async () => {
  const root = await repository();
  await keep(root, "any");
  const directory = (await knowledgeDeliveryStateDirectory(root, false))!;
  // A clock set back leaves every other file newer than the one written now.
  const ahead = new Date(Date.now() + 60_000);
  for (let index = 0; index < 256; index += 1) {
    const file = resolve(directory, `${index.toString(16).padStart(32, "0")}.json`);
    await writeFile(file, "{}");
    await utimes(file, ahead, ahead);
  }
  await keep(root, null);
  expect((await state(root)).preToolHookObservedAt).toBe(since);
  expect((await readdir(directory)).filter((name) => !name.includes("-"))).toHaveLength(192);
});

it("tells a delivery state folder that is missing from one it cannot read", async () => {
  const root = await repository();
  expect(await knowledgeDeliveryStateDirectory(root, false)).toBeNull();
  await keep(root, null);
  const integration = resolve(root, ".lervo/state/terminal-integration");
  await chmod(integration, 0o000);
  try {
    await expect(knowledgeDeliveryStateDirectory(root, false)).rejects.toMatchObject({
      code: "EACCES",
    });
  } finally {
    await chmod(integration, 0o700);
  }
  await rm(integration, { recursive: true });
  await writeFile(integration, "a file");
  await expect(knowledgeDeliveryStateDirectory(root, false)).rejects.toThrow(
    "Unsafe knowledge delivery state directory.",
  );
});

it.each([
  [0, ".lervo"],
  [1, ".lervo/state"],
  [2, ".lervo/state/terminal-integration"],
  [3, ".lervo/state/terminal-integration/knowledge-delivery"],
])("refuses delivery state whose level %i is a link", async (_level, linked) => {
  const root = await repository();
  await keep(root, null);
  await rename(resolve(root, linked), resolve(root, "elsewhere"));
  await symlink(resolve(root, "elsewhere"), resolve(root, linked), "dir");
  for (const create of [false, true])
    await expect(knowledgeDeliveryStateDirectory(root, create)).rejects.toThrow(
      "Unsafe knowledge delivery state directory.",
    );
});
