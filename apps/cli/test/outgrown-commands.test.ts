// ADR-0956: a command Lervo ended because of its memory is told to the session's agent, by its next
// tool call or prompt, once an answer carried it.
import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { recordOutgrownCommand } from "../src/hosted-outgrown-command.js";
import {
  OUTGROWN_NOTE_RETENTION_MS,
  OutgrownCommands,
  type OutgrownCommand,
} from "../src/outgrown-commands.js";
import { outgrownCommandLines } from "../src/terminal-outgrown-command.js";
import { hook, repository, tool } from "./knowledge-delivery-fixture.js";

const SESSION = "sha256:session";
const command: OutgrownCommand = {
  program: "Python",
  bytes: 13 * 1024 ** 3,
  limitBytes: 12 * 1024 ** 3,
  ended: true,
  reportedAt: "2026-12-25T02:20:00.000Z",
};

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })));
});

async function notes(): Promise<{ notes: OutgrownCommands; directory: string }> {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-outgrown-"));
  directories.push(directory);
  return { notes: new OutgrownCommands(directory), directory };
}

describe("the notes of ended commands", () => {
  it("keeps a note until the session's own agent read it, apart for each session", async () => {
    const { notes: kept, directory } = await notes();
    await kept.keep(SESSION, command);
    const [note] = await kept.unread(SESSION);
    expect(note).toMatchObject(command);
    expect(await kept.unread("sha256:other")).toEqual([]);
    // Read, but no answer carried it yet.
    expect(await kept.unread(SESSION)).toHaveLength(1);
    await kept.settle(SESSION, [note!.id]);
    expect(await kept.unread(SESSION)).toEqual([]);
    expect((await readdir(directory)).filter((name) => name.endsWith(".json"))).toEqual([]);
  });

  it("tells a subagent once and still tells the agent it works for", async () => {
    const { notes: kept } = await notes();
    await kept.keep(SESSION, command);
    const [note] = await kept.unread(SESSION, "sub-1");
    await kept.settle(SESSION, [note!.id], "sub-1");
    expect(await kept.unread(SESSION, "sub-1")).toEqual([]);
    expect(await kept.unread(SESSION, "sub-2")).toHaveLength(1);
    expect(await kept.unread(SESSION)).toHaveLength(1);
  });

  it("settles only what was read, and keeps the newest eight", async () => {
    const { notes: kept } = await notes();
    await kept.keep(SESSION, { ...command, program: "first" });
    const [first] = await kept.unread(SESSION);
    for (let index = 0; index < 8; index += 1)
      await kept.keep(SESSION, { ...command, program: `later-${index}` });
    await kept.settle(SESSION, [first!.id]);
    const programs = (await kept.unread(SESSION)).map(({ program }) => program);
    expect(programs).toEqual(Array.from({ length: 8 }, (_, index) => `later-${index}`));
  });

  it("removes the file of a session that did not run for a day, with the next note", async () => {
    const { notes: kept, directory } = await notes();
    const old = resolve(directory, "sha256-old.json");
    await writeFile(old, "{}");
    const then = new Date(Date.parse(command.reportedAt) - OUTGROWN_NOTE_RETENTION_MS - 1000);
    await utimes(old, then, then);
    await kept.keep(SESSION, command);
    expect(await readdir(directory)).not.toContain("sha256-old.json");
  });
});

describe("what the session's agent is told", () => {
  const launch = {
    schemaVersion: 1,
    workspaceId: "wsp_0123456789abcdef01234567",
    provider: "claude",
    projectId: "prj_outgrown0001",
    branch: "lervo/outgrown",
    conversationMode: "native",
    argumentDigest: `sha256:${"a".repeat(64)}`,
    settingsDigest: `sha256:${"b".repeat(64)}`,
    mcpConfigDigest: null,
    preparedAt: "2026-12-25T02:00:00.000Z",
  } as const;
  const { reportedAt: _reportedAt, ...reported } = command;
  const reportedNow = () => new Date(command.reportedAt);

  /** A repository, and a launched session one of whose commands Lervo ended. */
  async function ended(sessionId: string) {
    const root = await repository();
    await recordHostedLaunch(hostedLaunchRecordsPath(), { ...launch, sessionId });
    expect(await recordOutgrownCommand(sessionId, reported, reportedNow)).toEqual({
      status: "recorded",
    });
    return { root, session: { session_id: sessionId } };
  }
  const context = (answer: Awaited<ReturnType<typeof tool>>) =>
    answer.hookSpecificOutput?.additionalContext ?? "";

  it("says at the next tool call what ended, why, and what to do, once", async () => {
    const { root, session } = await ended("11111111-4a1c-4c2e-9f3a-1d2e3f4a5b6c");
    const told = context(await tool(root, "Bash", { command: "ls" }, session));
    expect(told).toContain("(command_outgrew_memory)");
    expect(told).toContain(
      '"Python", counted with everything its command started, held 13.0 GiB; one command may take 12.0 GiB on this computer.',
    );
    expect(told).toContain("work on less at a time");
    expect(context(await tool(root, "Bash", { command: "ls" }, session))).not.toContain("Python");
  });

  it("says at the next prompt what no tool call told", async () => {
    const { root, session } = await ended("22222222-4a1c-4c2e-9f3a-1d2e3f4a5b6c");
    const prompt = () =>
      hook(root, [], { hook_event_name: "UserPromptSubmit", prompt: "Go on", ...session });
    expect(context(await prompt())).toContain("(command_outgrew_memory)");
    expect(context(await prompt())).not.toContain("command_outgrew_memory");
  });

  it("leaves a note the answer has no room for, and one whose answer never went out", async () => {
    const providerSessionId = "33333333-4a1c-4c2e-9f3a-1d2e3f4a5b6c";
    await ended(providerSessionId);
    const session = { provider: "claude" as const, providerSessionId };
    expect(await outgrownCommandLines(session, process.env, 40)).toBeNull();
    const lines = await outgrownCommandLines(session, process.env);
    expect(await outgrownCommandLines(session, process.env)).toMatchObject({ text: lines!.text });
    await lines!.shown();
    expect(await outgrownCommandLines(session, process.env)).toBeNull();
  });

  it("says that some of the command still runs", async () => {
    const providerSessionId = "44444444-4a1c-4c2e-9f3a-1d2e3f4a5b6c";
    await recordHostedLaunch(hostedLaunchRecordsPath(), {
      ...launch,
      sessionId: providerSessionId,
    });
    await recordOutgrownCommand(providerSessionId, { ...reported, ended: false }, reportedNow);
    const lines = await outgrownCommandLines(
      { provider: "claude", providerSessionId },
      {
        ...process.env,
      },
    );
    expect(lines!.text).toContain("still ran after they were killed");
  });

  it("answers that it does not know a session no launch started", async () => {
    expect(await recordOutgrownCommand("unknown", reported)).toEqual({
      status: "unknown_session",
    });
  });
});
