import { appendFile, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { agentInstructionSubject, sha256 } from "@lervo/repository-knowledge";
import {
  readSendBackRecord,
  updateSendBackRecord,
  type OwnerRuleTurnAsk,
  type RuleSendBackRecord,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import {
  checkRuleLine,
  QUIET_STRETCH_BYTES,
  type RuleLineCheckPorts,
} from "../src/rule-line-check.js";
import { LINE_CHECK_BYTES, lineWordsSince } from "../src/rule-line-words.js";

import {
  assistant,
  englishJudge,
  now,
  recordJudge,
  RULE,
  twoRuleJudge,
} from "./turn-judgment-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A prompt as Claude Code records it. */
const prompt = (id: string) =>
  JSON.stringify({
    type: "user",
    uuid: `u-${id}`,
    promptId: id,
    turnPromptId: id,
    message: { content: [{ type: "text", text: "확인해 주세요." }] },
  });
const toolUse = JSON.stringify({
  type: "assistant",
  message: {
    id: "m-tool",
    model: "m",
    content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }],
  },
});

async function transcript(lines: string[]) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-line-check-"));
  roots.push(root);
  const path = resolve(root, "session.jsonl");
  await writeFile(path, lines.map((line) => `${line}\n`).join(""));
  return { root, path };
}

describe("the words a tool call's line check reads (ADR-0854)", () => {
  it("reads the running turn's whole lines after the last prompt, and leaves a line not yet ended", async () => {
    const { path } = await transcript([
      prompt("p1"),
      assistant("m1", "앞선 턴이에요."),
      prompt("p2"),
      assistant("m2", "Now the diffs."),
    ]);
    const ended = (await stat(path)).size;
    await appendFile(path, '{"type":"assistant"');
    const size = (await stat(path)).size;
    const words = await lineWordsSince(path, 0, size, claudeKnowledge);
    expect(words.lines).toEqual([assistant("m2", "Now the diffs.")]);
    expect(words.end).toBe(ended);
    expect(words.start).toBe(ended - Buffer.byteLength(`${assistant("m2", "Now the diffs.")}\n`));
    expect(words.skipped).toBe(0);
  });

  it("counts the running turn's words before one read's bytes as skipped, and never a part line", async () => {
    const long = assistant("m1", "가".repeat(LINE_CHECK_BYTES / 3));
    const { path } = await transcript([prompt("p1"), long, assistant("m2", "Now the diffs.")]);
    const size = (await stat(path)).size;
    const words = await lineWordsSince(path, 0, size, claudeKnowledge);
    // The read starts inside the long line, which is dropped, not read in part.
    expect(words.lines).toEqual([assistant("m2", "Now the diffs.")]);
    // The words start where the stretch did; what came before the line read is skipped.
    expect(words.start).toBe(0);
    expect(words.skipped).toBe(size - Buffer.byteLength(`${assistant("m2", "Now the diffs.")}\n`));
    // A prompt in what was read: the bytes before the read were an earlier turn's.
    const { path: prompted } = await transcript([
      long,
      prompt("p2"),
      assistant("m2", "Now the diffs."),
    ]);
    const after = await lineWordsSince(prompted, 0, (await stat(prompted)).size, claudeKnowledge);
    expect(after).toMatchObject({ lines: [assistant("m2", "Now the diffs.")], skipped: 0 });
  });
});

describe("a tool call's line check of owner rules (ADR-0854)", () => {
  function ports(fields: Partial<RuleLineCheckPorts> & { ask?: OwnerRuleTurnAsk } = {}) {
    const opened: number[] = [];
    const calls: string[] = [];
    const { ask, ...rest } = fields;
    return {
      opened,
      calls,
      ports: {
        openAsk: async (_provider, deadline) => {
          opened.push(deadline);
          return { judge: { provider: "claude", model: "haiku" }, ask: ask ?? englishJudge(calls) };
        },
        rules: async () => [RULE],
        instructions: async () => [],
        agent: async () => ({
          status: "agent",
          agent: { agentId: "agt_noel", conversationId: "wsp_1" },
        }),
        writtenRecords: async () => [],
        now: () => now,
        clock: () => 1_000,
        ...rest,
      } satisfies RuleLineCheckPorts,
    };
  }
  const input = (root: string, path: string) => ({
    evidenceRoot: root,
    executionRoot: root,
    provider: "claude" as const,
    providerSessionId: "session-1",
    transcriptPath: path,
    reading: claudeKnowledge,
  });
  const session = { provider: "claude" as const, providerSessionId: "session-1" };

  it("judges the agent's own instructions beside the rules, and nothing when they cannot be read (ADR-0852)", async () => {
    const own = agentInstructionSubject({
      agentId: "agt_noel",
      displayName: "Noel",
      instructionId: "ain_1",
      kind: "habit",
      text: "Answer in Korean.",
    });
    const { root, path } = await transcript([prompt("p1"), assistant("m1", "Now the diffs.")]);
    const asked: unknown[] = [];
    const fake = ports({
      ask: twoRuleJudge(),
      instructions: async (...from) => {
        asked.push(from);
        return [own];
      },
    });
    expect(await checkRuleLine(input(root, path), fake.ports)).toBe("finished");
    expect(asked).toEqual([[root, "agt_noel"]]);
    const sent = (await readSendBackRecord(root, session))!.sendBacks;
    expect(sent.map((item) => item.ruleId).sort()).toEqual([own.ruleId, RULE.ruleId].sort());

    const unread = await transcript([prompt("p1"), assistant("m1", "Now the diffs.")]);
    const none = ports({
      instructions: async () => {
        throw new Error("registry");
      },
    });
    expect(await checkRuleLine(input(unread.root, unread.path), none.ports)).toBe("finished");
    expect(none.opened).toEqual([]);
    const left = await readSendBackRecord(unread.root, session);
    expect(left).toMatchObject({ sendBacks: [], unchecked: { stretches: 1 } });
    expect(left!.unchecked.bytes).toBeGreaterThan(0);
  });

  it("records a break of any rule it judged, with the rule and the words, once", async () => {
    const { root, path } = await transcript([prompt("p1"), assistant("m1", "Now the diffs.")]);
    const fake = ports();
    expect(await checkRuleLine(input(root, path), fake.ports)).toBe("finished");
    expect(fake.opened).toEqual([1_000 + 60_000]);
    const record = await readSendBackRecord(root, session);
    expect(record).toMatchObject({
      transcriptPath: path,
      checkedTo: (await stat(path)).size,
      unchecked: { stretches: 0, bytes: 0 },
      sendBacks: [
        {
          source: "line_check",
          ruleId: RULE.ruleId,
          quote: "Now the diffs.",
          path,
          outcome: "pending",
        },
      ],
    });
    expect(record!.sendBacks[0]!.rule).toContain("Conversation language is Korean");
    // Nothing new since: no second check, no call.
    expect(await checkRuleLine(input(root, path), fake.ports)).toBe("not_claimed");
    expect(fake.opened).toHaveLength(1);
  });

  it("records each provider call it made, with where the words it judged end (ADR-0875)", async () => {
    const { root, path } = await transcript([prompt("p1"), assistant("m1", "Now the diffs.")]);
    await checkRuleLine(input(root, path), ports().ports);
    const day = now.toISOString().slice(0, 10);
    const lines = (
      await readFile(resolve(root, `.lervo/state/knowledge/judgment-calls/${day}.jsonl`), "utf8")
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { kind: string });
    const call = {
      source: "line_check",
      provider: "claude",
      model: "haiku",
      sessionDigest: sha256("session-1"),
      turnKey: null,
      wordsEnd: (await stat(path)).size,
    };
    expect(lines.filter((line) => line.kind === "start")).toMatchObject([
      { ...call, stage: "judge" },
      { ...call, stage: "check" },
    ]);
    // The fake reports no usage, so its tokens stay unknown.
    expect(lines.filter((line) => line.kind === "end")).toMatchObject([
      { status: "answered", tokens: null },
      { status: "answered", tokens: null },
    ]);
  });

  it("leaves a send-back pending when the words right after its delivery were too far back to read", async () => {
    const { root, path } = await transcript([prompt("p1"), assistant("m1", "Now the diffs.")]);
    await checkRuleLine(input(root, path), ports().ports);
    const deliveredOffset = (await stat(path)).size;
    await updateSendBackRecord(
      root,
      session,
      (current) => ({
        record: {
          ...current!,
          sendBacks: current!.sendBacks.map((item) => ({
            ...item,
            deliveredAt: now.toISOString(),
            deliveredOffset,
          })),
        },
        result: undefined,
      }),
      { waitMs: 200 },
    );
    const output = JSON.stringify({ type: "user", toolUseResult: "x".repeat(LINE_CHECK_BYTES) });
    const later = [assistant("m2", "Broken again."), output, assistant("m3", "이제 봐요.")];
    await appendFile(path, later.map((line) => `${line}\n`).join(""));
    expect(await checkRuleLine(input(root, path), ports().ports)).toBe("finished");
    const record = await readSendBackRecord(root, session);
    expect(record).toMatchObject({ checkedTo: (await stat(path)).size });
    expect(record!.unchecked.bytes).toBeGreaterThan(LINE_CHECK_BYTES);
    expect(record!.sendBacks.map((item) => item.outcome)).toEqual(["pending"]);
  });

  it("writes nothing for a stretch with no message of the agent, and judges the words after it once", async () => {
    const { root, path } = await transcript([prompt("p1"), assistant("m1", "이제 봐요.")]);
    await checkRuleLine(input(root, path), ports().ports);
    const directory = resolve(root, ".lervo/state/knowledge/send-backs");
    const [name] = await readdir(directory);
    const kept = await stat(resolve(directory, name!));
    const quiet = ports();
    for (let call = 0; call < 3; call += 1) {
      await appendFile(path, `${toolUse}\n`);
      expect(await checkRuleLine(input(root, path), quiet.ports)).toBe("quiet");
    }
    expect(quiet.opened).toEqual([]);
    const still = await stat(resolve(directory, name!));
    expect([still.ino, still.mtimeMs]).toEqual([kept.ino, kept.mtimeMs]);

    await appendFile(path, `${assistant("m2", "Now the diffs.")}\n${toolUse}\n`);
    const spoken = ports();
    expect(await checkRuleLine(input(root, path), spoken.ports)).toBe("finished");
    expect(await checkRuleLine(input(root, path), spoken.ports)).toBe("not_claimed");
    expect(spoken.opened).toHaveLength(1);
    expect(await readSendBackRecord(root, session)).toMatchObject({
      checkedTo: (await stat(path)).size,
      unchecked: { stretches: 0, bytes: 0 },
      sendBacks: [{ quote: "Now the diffs." }],
    });
  });

  it("judges no words a session copied from the one it continues (ADR-1168)", async () => {
    const earlier = [prompt("p1"), assistant("m1", "Now the diffs.")];
    const { root, path } = await transcript([
      JSON.stringify({ type: "derived-from", sessions: [{ id: "earlier", via: "fork" }] }),
      JSON.stringify({ type: "queue-operation", timestamp: "2026-12-31T05:18:29.156Z" }),
      ...earlier.map((line) =>
        JSON.stringify({ uuid: "a", timestamp: "2026-12-31T05:17:39.419Z", ...JSON.parse(line) }),
      ),
    ]);
    const { ports: asked, opened } = ports();
    expect(await checkRuleLine(input(root, path), asked)).toBe("not_claimed");

    // Its own words are read from where they start, and the copied ones count as no miss.
    await appendFile(
      path,
      `${JSON.stringify({ uuid: "b", timestamp: "2026-12-31T05:18:30.000Z", ...JSON.parse(assistant("m2", "Now mine.")) })}\n`,
    );
    expect(await checkRuleLine(input(root, path), asked)).toBe("finished");
    expect(opened).toHaveLength(1);
    expect(await readSendBackRecord(root, session)).toMatchObject({
      unchecked: { stretches: 0, bytes: 0 },
      sendBacks: [{ quote: "Now mine." }],
    });
  });

  it("reads the words of a transcript that became shorter, quiet at first, and grew again", async () => {
    const long = assistant("m1", "가".repeat(400));
    const { root, path } = await transcript([prompt("p1"), long]);
    await checkRuleLine(input(root, path), ports().ports);
    await writeFile(path, `${prompt("p2")}\n${toolUse}\n`);
    expect(await checkRuleLine(input(root, path), ports().ports)).toBe("finished");
    await appendFile(path, `${assistant("m2", "Now the diffs.")}\n${long}\n`);
    expect(await checkRuleLine(input(root, path), ports().ports)).toBe("finished");
    expect((await readSendBackRecord(root, session))!.sendBacks).toMatchObject([
      { quote: "Now the diffs." },
    ]);
  });

  it("makes no record for a session that said nothing yet", async () => {
    const { root, path } = await transcript([prompt("p1"), toolUse]);
    expect(await checkRuleLine(input(root, path), ports().ports)).toBe("quiet");
    expect(await readSendBackRecord(root, session)).toBeNull();
  });

  it("moves on past a stretch with no message once it is long, without a call", async () => {
    const { root, path } = await transcript([prompt("p1"), toolUse]);
    const output = JSON.stringify({ type: "user", toolUseResult: "x".repeat(QUIET_STRETCH_BYTES) });
    await appendFile(path, `${output}\n`);
    const fake = ports();
    expect(await checkRuleLine(input(root, path), fake.ports)).toBe("finished");
    expect(fake.opened).toEqual([]);
    expect(await readSendBackRecord(root, session)).toMatchObject({
      checkedTo: (await stat(path)).size,
      unchecked: { stretches: 0, bytes: 0 },
      sendBacks: [],
    });
  });

  it("denies nothing for words Claude Code retold, which the agent did not write (pli_ea7b1621)", async () => {
    const retold = JSON.stringify({
      type: "assistant",
      thinkingDisplay: "updates",
      message: {
        id: "m1",
        model: "m",
        content: [{ type: "thinking", thinking: "Now the diffs." }],
      },
    });
    const { root, path } = await transcript([prompt("p1"), retold, toolUse]);
    const fake = ports();
    expect(await checkRuleLine(input(root, path), fake.ports)).toBe("finished");
    expect(fake.opened).toEqual([]);
    expect(await readSendBackRecord(root, session)).toMatchObject({
      checkedTo: (await stat(path)).size,
      unchecked: { stretches: 0, bytes: 0 },
      retold: { messages: 1, earlierNotCounted: false },
      sendBacks: [],
    });
    // The next stretch adds to the count, also when its judgment does not finish.
    await appendFile(path, `${retold}\n${assistant("m2", "확인했어요.")}\n${retold}\n`);
    const failing = ports({ rules: async () => null });
    expect(await checkRuleLine(input(root, path), failing.ports)).toBe("finished");
    expect(await readSendBackRecord(root, session)).toMatchObject({
      unchecked: { stretches: 1 },
      retold: { messages: 3, earlierNotCounted: false },
    });
  });

  it("keeps an older record's retold messages unknown when its read fails, and once it counts", async () => {
    const retold = JSON.stringify({
      type: "assistant",
      thinkingDisplay: "updates",
      message: { id: "m1", model: "m", content: [{ type: "thinking", thinking: "다시 봅니다." }] },
    });
    const { root, path } = await transcript([prompt("p1"), retold]);
    await updateSendBackRecord(
      root,
      session,
      () => {
        const older: RuleSendBackRecord = {
          provider: "claude",
          transcriptPath: null,
          checkedTo: 0,
          unchecked: { stretches: 0, bytes: 0 },
          sendBacks: [],
          updatedAt: now.toISOString(),
        };
        return { record: older, result: null };
      },
      { waitMs: 200 },
    );
    const unread = {
      ...claudeKnowledge,
      turnPrompt: () => {
        throw new Error("unread");
      },
    };
    const failing = { ...input(root, path), reading: unread };
    expect(await checkRuleLine(failing, ports().ports)).toBe("released");
    expect(await readSendBackRecord(root, session)).not.toHaveProperty("retold");
    expect(await checkRuleLine(input(root, path), ports().ports)).toBe("finished");
    expect(await readSendBackRecord(root, session)).toMatchObject({
      retold: { messages: 1, earlierNotCounted: true },
    });
  });

  it("sends back a break in a work record the agent wrote, at the record's own place (ADR-0877)", async () => {
    const { root, path } = await transcript([prompt("p1"), assistant("m1", "맡겼어요.")]);
    const linkedWorktree = resolve(root, "worktree");
    const record = { title: "Rust 폴더", doneWhen: "Rust 결과물만 줄어요", at: 7 };
    const read: unknown[] = [];
    const fake = ports({
      ask: recordJudge,
      writtenRecords: async ({ root: from, agent }) => {
        read.push([from, agent]);
        return [record];
      },
    });
    expect(
      await checkRuleLine({ ...input(root, path), executionRoot: linkedWorktree }, fake.ports),
    ).toBe("finished");
    // The repository's records, not those of the worktree the session works in.
    expect(read).toEqual([[root, { agentId: "agt_noel", conversationId: "wsp_1" }]]);
    expect(await readSendBackRecord(root, session)).toMatchObject({
      unchecked: { stretches: 0, bytes: 0 },
      sendBacks: [{ ruleId: RULE.ruleId, quote: record.doneWhen, at: 7, outcome: "pending" }],
    });
  });

  it("judges a record written in a stretch with no message, in one judgment (ADR-0877)", async () => {
    const { root, path } = await transcript([prompt("p1"), toolUse]);
    const record = { title: "Rust 폴더", doneWhen: "Rust 결과물만 줄어요", at: 7 };
    const fake = ports({ ask: recordJudge, writtenRecords: async () => [record] });
    expect(await checkRuleLine(input(root, path), fake.ports)).toBe("finished");
    expect(fake.opened).toHaveLength(1);
    expect(await readSendBackRecord(root, session)).toMatchObject({
      unchecked: { stretches: 0, bytes: 0 },
      sendBacks: [{ quote: record.doneWhen, at: 7 }],
    });
  });

  it("counts a stretch with no message unchecked, without a call, when its records cannot be read", async () => {
    const { root, path } = await transcript([prompt("p1"), toolUse]);
    const fake = ports({
      writtenRecords: async () => {
        throw new Error("store");
      },
    });
    expect(await checkRuleLine(input(root, path), fake.ports)).toBe("finished");
    expect(fake.opened).toEqual([]);
    expect(await readSendBackRecord(root, session)).toMatchObject({ unchecked: { stretches: 1 } });
  });

  it("still sends the words back but counts them unchecked when the records cannot be read", async () => {
    const unreadable = async () => {
      throw new Error("store");
    };
    for (const fields of [
      { writtenRecords: unreadable },
      { agent: unreadable },
      { agent: async () => ({ status: "unreadable" as const }) },
    ]) {
      const { root, path } = await transcript([prompt("p1"), assistant("m1", "Now the diffs.")]);
      expect(await checkRuleLine(input(root, path), ports(fields).ports)).toBe("finished");
      expect(await readSendBackRecord(root, session)).toMatchObject({
        unchecked: { stretches: 1 },
        sendBacks: [{ quote: "Now the diffs." }],
      });
    }
  });

  it("judges only the words of a session that is no agent's", async () => {
    const { root, path } = await transcript([prompt("p1"), assistant("m1", "맡겼어요.")]);
    const fake = ports({
      agent: async () => ({ status: "none" }),
      writtenRecords: async () => {
        throw new Error("read");
      },
    });
    await checkRuleLine(input(root, path), fake.ports);
    expect(await readSendBackRecord(root, session)).toMatchObject({
      unchecked: { stretches: 0 },
      sendBacks: [],
    });
  });

  it("counts the words unchecked when the rules cannot be read or the judgment does not finish", async () => {
    for (const fields of [
      { rules: async () => null },
      { ask: (async () => ({ status: "failed", reason: "timeout" })) as OwnerRuleTurnAsk },
    ]) {
      const { root, path } = await transcript([prompt("p1"), assistant("m1", "Now the diffs.")]);
      expect(await checkRuleLine(input(root, path), ports(fields).ports)).toBe("finished");
      const record = await readSendBackRecord(root, session);
      expect(record!.sendBacks).toEqual([]);
      expect(record!.unchecked).toEqual({
        stretches: 1,
        bytes: Buffer.byteLength(`${assistant("m1", "Now the diffs.")}\n`),
      });
    }
  });

  it("claims nothing for a transcript that is not there", async () => {
    const { root } = await transcript([]);
    const fake = ports();
    expect(await checkRuleLine(input(root, resolve(root, "missing.jsonl")), fake.ports)).toBe(
      "not_claimed",
    );
    expect(await readSendBackRecord(root, session)).toBeNull();
  });
});
