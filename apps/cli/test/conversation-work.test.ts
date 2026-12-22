import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  askOwner,
  askWork,
  assignWork,
  finishWork,
  foldWorkLedger,
  OWNER,
  ownerWrote,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
  withTurnNames,
} from "@lervo/repository-knowledge";
import { changeAgentStatus } from "@lervo/agent-workforce";
import { openProjectStorage } from "@lervo/project-storage";
import { moveWork } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { conversationClosingEffects } from "../src/conversation-closing.js";
import {
  closedWorktreeFilesDirectory,
  conversationCleanupReportPath,
  presentCleanupReport,
  readConversationCleanupReport,
} from "../src/conversation-cleanup-report.js";
import { noteFinishedConversations } from "../src/conversation-finished.js";
import {
  agentParties,
  conversationParties,
  conversationWorkFinished,
  readWork,
  retireParties,
} from "../src/conversation-work.js";
import {
  hostedConversationProfilesPath,
  readHostedConversationProfiles,
} from "../src/hosted-conversation-profiles.js";
import {
  hostedLaunchRecordsPath,
  latestHostedLaunch,
  markHostedWorkspaceRetired,
  recordHostedLaunch,
} from "../src/hosted-launch-records.js";
import {
  retireHostedWorkspace,
  type WorkspaceRetireEffects,
} from "../src/hosted-workspace-retire.js";
import { hostedWorkspaceRetireEffects } from "../src/hosted-workspace-retire-effects.js";
import type { ReadSessionTranscript } from "../src/room-session-transcript.js";
import { runWorkCommand } from "../src/work-command.js";
import { readWorkWords, workWordsDirectory } from "../src/work-words-store.js";
import { worktreeState } from "../src/conversation-worktree-state.js";
import { retryLeftWorktrees } from "../src/left-worktree-retry.js";
import {
  caller,
  CONVERSATION,
  io,
  repository,
  sessionStateDirectory,
  useSessionFixture,
} from "./agent-session-fixture.js";

useSessionFixture();

const SUB = `wsp_${"5".repeat(24)}`;
const ROOT_ITEM = `pli_${"1".repeat(24)}`;
const now = () => new Date().toISOString();
const party = (agentId: string, workspaceId = CONVERSATION): WorkAgent => ({
  kind: "agent",
  agentId,
  workspaceId,
});

/** Juno's conversation with the owner, and Orin's sub-conversation of it, with its own worktree. */
async function setup() {
  const { root, juno, orin } = await repository(22);
  const environment = { LERVO_USER_STATE_DIRECTORY: sessionStateDirectory() };
  const records = hostedLaunchRecordsPath(environment);
  const opened = await openProjectStorage(root);
  const { projectId } = opened.manifest;
  await opened.close();
  const worktree = resolve(root, "..", `${root.split("/").at(-1)}-sub`);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-C", cwd, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args],
      { encoding: "utf8" },
    ).trim();
  git(root, "worktree", "add", "-q", "-b", "lervo/sub-abcdef", worktree);
  await recordHostedLaunch(records, {
    schemaVersion: 1,
    workspaceId: SUB,
    sessionId: "sub-session",
    provider: "claude",
    projectId,
    branch: "lervo/sub-abcdef",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: now(),
    agentId: orin,
    parent: CONVERSATION,
  });
  const move = async (decide: (ledger: WorkLedger) => WorkMove) => {
    const storage = await openProjectStorage(root);
    try {
      const made = moveWork(storage, decide, { now: now() });
      if (!made.ok) throw new Error(made.code);
      return made.itemId;
    } finally {
      await storage.close();
    }
  };
  let turnItem = ROOT_ITEM;
  let messages = 0;
  const owner = async () => {
    messages += 1;
    turnItem = await move((ledger) =>
      ownerWrote(ledger, {
        agent: party(juno),
        itemId: `pli_${messages.toString(16).repeat(24).slice(0, 24)}`,
        title: "The owner's message",
        startsTurn: true,
        now: now(),
      }),
    );
  };
  await owner();
  const give = (title = "Write the parser") =>
    move((ledger) =>
      assignWork(ledger, {
        itemId: `pli_${Buffer.from(title).toString("hex").padEnd(24, "0").slice(0, 24)}`,
        by: party(juno),
        to: party(orin, SUB),
        parentId: turnItem,
        title,
        doneWhen: "it is written",
        after: [],
        now: now(),
      }),
    );
  const finish = (itemId: string, by: WorkAgent) =>
    move((ledger) =>
      finishWork(ledger, {
        itemId,
        by,
        turnItemId: itemId,
        result: { commit: null, branch: null, verdict: null, messageDigest: null },
        now: now(),
      }),
    );
  const effects: WorkspaceRetireEffects = {
    latestLaunch: (workspaceId) => latestHostedLaunch(records, workspaceId),
    sessionsOf: async () => [],
    membersOf: async () => [],
    membersForgotten: async () => false,
    repositoryRoot: async () => root,
    worktreeOf: async (_root, branch) => (branch === "lervo/sub-abcdef" ? worktree : null),
    worktreesElsewhere: async () => [],
    inUse: async () => false,
    hasChanges: async (path) => git(path, "status", "--porcelain") !== "",
    keepChanges: async () => {
      throw new Error("not asked for");
    },
    removeWorktree: async (_root, path) => void git(root, "worktree", "remove", path),
    branchExists: async () => true,
    branchMerged: async () => false,
    branchCheckedOut: async () => false,
    deleteBranch: async () => undefined,
    removeSessionSettings: async () => undefined,
    markRetired: async () => undefined,
    conversation: {
      assertRetirable: async () => undefined,
      worktreeOf: async () => null,
      holds: async () => async () => undefined,
      retire: async () => undefined,
    },
    closing: conversationClosingEffects(environment),
  };
  return {
    root,
    juno,
    orin,
    environment,
    projectId,
    worktree,
    git,
    move,
    owner,
    give,
    finish,
    effects,
    note: async () => noteFinishedConversations(projectId, await readWork(root), environment),
    doneAt: async () =>
      (await readHostedConversationProfiles(hostedConversationProfilesPath(environment))).get(SUB)
        ?.doneAt,
    report: () => readConversationCleanupReport(conversationCleanupReportPath(environment)),
    close: () => retireHostedWorkspace(SUB, effects, { finished: true }),
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Orin's work is given, done, and taken by Juno, so the sub-conversation has none left. */
async function finished(at: Setup): Promise<void> {
  const work = await at.give();
  await at.finish(work, party(at.orin, SUB));
  await at.finish(ROOT_ITEM, party(at.juno));
  await at.note();
}

const hooks = fileURLToPath(
  new URL(
    "../../../packages/event-store-sqlite/test/support/register-workspace-source.mjs",
    import.meta.url,
  ),
);
/** Closes the conversation and, once its worktree is gone, waits to be killed. */
const KILLED = `
  const [root, worktree, source] = process.argv.slice(1);
  const { execFileSync } = await import("node:child_process");
  const { conversationClosingEffects } = await import(source + "/conversation-closing.ts");
  const { hostedLaunchRecordsPath, latestHostedLaunch } = await import(source + "/hosted-launch-records.ts");
  const { retireHostedWorkspace } = await import(source + "/hosted-workspace-retire.ts");
  const records = hostedLaunchRecordsPath();
  const nothing = async () => undefined;
  await retireHostedWorkspace("${SUB}", {
    latestLaunch: (id) => latestHostedLaunch(records, id),
    sessionsOf: async () => [],
    membersOf: async () => [],
    membersForgotten: async () => false,
    repositoryRoot: async () => root,
    worktreeOf: async () => worktree,
    worktreesElsewhere: async () => [],
    inUse: async () => false,
    hasChanges: async () => false,
    removeWorktree: async () => {
      execFileSync("git", ["-C", root, "worktree", "remove", worktree]);
      process.stdout.write("removed\\n");
      await new Promise((settle) => setTimeout(settle, 60000));
    },
    branchExists: async () => true,
    branchMerged: async () => false,
    branchCheckedOut: async () => false,
    deleteBranch: nothing,
    removeSessionSettings: nothing,
    markRetired: nothing,
    conversation: { assertRetirable: nothing, worktreeOf: async () => null, holds: async () => nothing, retire: nothing },
    closing: conversationClosingEffects(),
  }, { finished: true });
`;

describe("a sub-conversation whose work has ended (ADR-0700)", () => {
  it("is finished only once it had work and none of it is open, a result that waits included", async () => {
    const at = await setup();
    const state = async () => {
      await at.note();
      return (await at.doneAt()) !== undefined;
    };
    expect(await state()).toBe(false);
    const work = await at.give();
    expect(await state()).toBe(false);
    await at.finish(work, party(at.orin, SUB));
    // Juno may still send the result back.
    expect(await state()).toBe(false);
    await at.finish(ROOT_ITEM, party(at.juno));
    expect(await state()).toBe(true);
  });

  it("is open again when work comes in", async () => {
    const at = await setup();
    const work = await at.give();
    await at.finish(work, party(at.orin, SUB));
    await at.move((ledger) => ({
      ok: true,
      itemId: work,
      events: [
        {
          type: "plan.work.changed",
          payload: {
            record: {
              ...ledger.records.get(work)!,
              revision: ledger.records.get(work)!.revision + 1,
              state: "done",
            },
            cause: "closed",
            by: party(at.juno),
          },
        },
      ],
    }));
    await at.note();
    expect(await at.doneAt()).toBeDefined();
    await at.give("More of it");
    await at.note();
    expect(await at.doneAt()).toBeUndefined();
    await expect(at.close()).rejects.toMatchObject({ code: "conversation_not_finished" });
  });

  /** The record of Orin's work goes to the owner, as rule 2 sends it, or stopped by the owner. */
  async function toOwner(at: Setup, stopped: boolean): Promise<string> {
    const work = await at.give();
    await at.move((ledger) => {
      const record = ledger.records.get(work)!;
      return {
        ok: true,
        itemId: work,
        events: [
          {
            type: "plan.work.changed",
            payload: {
              record: {
                ...record,
                revision: record.revision + 1,
                with: { kind: "owner" },
                ...(stopped ? { stopped: party(at.orin, SUB) } : {}),
              },
              cause: stopped ? "stopped" : "up",
              by: party(at.juno),
            },
          },
        ],
      };
    });
    return work;
  }

  it("is finished when only the owner holds its open work, which stays open (pli_8a906bf8)", async () => {
    // 38 finished sub-conversations sat idle for up to six days because a record rule 2 had sent
    // to the owner named their agent, until Yuna retired them by hand on 2026-12-06.
    const at = await setup();
    const work = await toOwner(at, false);
    await at.note();
    expect(await at.doneAt()).toBeDefined();
    await at.close();
    const reading = await at.report();
    const [closed] = reading.status === "read" ? reading.report.removed : [];
    expect(closed).toMatchObject({ workspaceId: SUB });
    expect((await readWork(at.root)).records.get(work)).toMatchObject({ state: "open" });
    // Restore still brings it back.
    execFileSync("sh", ["-c", closed!.restore[0]!]);
    expect(at.git(at.root, "worktree", "list")).toContain(at.worktree);
  });

  /** Orin's work with its question for the owner, below the open conversation it came from. */
  async function onlyAsks(at: Setup): Promise<{ work: string; question: string }> {
    const work = await at.give();
    const question = `pli_${"e".repeat(24)}`;
    await at.move((ledger) =>
      askOwner(ledger, {
        itemId: work,
        questionId: question,
        by: party(at.orin, SUB),
        title: "A or B?",
        doneWhen: null,
        now: now(),
      }),
    );
    return { work, question };
  }

  it("is finished when only the owner's answer is missing, and its work goes on above (ADR-0879)", async () => {
    // Four sub-conversations sat in the owner's list on 2026-12-22; two waited only for answers.
    const at = await setup();
    const { work, question } = await onlyAsks(at);
    await at.note();
    expect(await at.doneAt()).toBeDefined();
    await at.close();
    expect(at.git(at.root, "worktree", "list")).not.toContain(at.worktree);
    const ledger = await readWork(at.root);
    const above = party(at.orin);
    expect(ledger.records.get(work)).toMatchObject({ state: "open", worker: above, with: above });
    expect(ledger.records.get(question)).toMatchObject({
      state: "open",
      question: true,
      worker: above,
      with: OWNER,
    });
  });

  it("keeps what its question said while its worktree still stands (ADR-0879)", async () => {
    const at = await setup();
    const { question } = await onlyAsks(at);
    // A session's transcript is read through its worktree, as `sessionTranscript` does.
    const transcript: ReadSessionTranscript = async (_sessionId, sinceMs) =>
      existsSync(at.worktree)
        ? (async function* () {
            const content = { kind: "agent_message", text: "A keeps old files." } as const;
            yield { content, createdAtMs: sinceMs + 1, endsTurn: true } as const;
          })()
        : null;
    const closing = conversationClosingEffects(at.environment, transcript);
    await retireHostedWorkspace(SUB, { ...at.effects, closing }, { finished: true });
    expect(existsSync(at.worktree)).toBe(false);
    expect(await readWorkWords(question, workWordsDirectory(at.environment))).toMatchObject([
      { text: "A keeps old files.", closed: { branch: "lervo/sub-abcdef" } },
    ]);
  });

  it("removes nothing when what its question said cannot be kept (ADR-0879)", async () => {
    const at = await setup();
    await onlyAsks(at);
    // A file where the words' folder belongs, so no word can be written.
    await writeFile(workWordsDirectory(at.environment), "");
    await expect(at.close()).rejects.toMatchObject({ code: "conversation_not_recorded" });
    expect(at.git(at.root, "worktree", "list")).toContain(at.worktree);
    expect(conversationParties(await readWork(at.root), SUB)).not.toEqual([]);
  });

  it("tries a left worktree again although all its work went on above (ADR-0879)", async () => {
    const at = await setup();
    await writeFile(resolve(at.root, ".git/info/exclude"), "copy/\n");
    await mkdir(resolve(at.worktree, "copy/.git"), { recursive: true });
    await onlyAsks(at);
    expect(await at.close()).toMatchObject({ worktree: "kept" });
    expect(conversationParties(await readWork(at.root), SUB)).toEqual([]);
    await rm(resolve(at.worktree, "copy"), { recursive: true });
    const close = () => retireHostedWorkspace(SUB, at.effects, { finished: true, again: true });
    const reportPath = conversationCleanupReportPath(at.environment);
    expect(await retryLeftWorktrees({ reportPath, state: worktreeState, close })).toEqual({
      closedAgain: [SUB],
      refused: [],
    });
  });

  it("is not finished while an agent still has work beside the question", async () => {
    const at = await setup();
    await onlyAsks(at);
    await at.give("Another");
    await at.note();
    expect(await at.doneAt()).toBeUndefined();
    await expect(at.close()).rejects.toMatchObject({ code: "conversation_not_finished" });
  });

  it("hands its question's work back when the owner removes the conversation", async () => {
    const at = await setup();
    const { work } = await onlyAsks(at);
    await retireHostedWorkspace(SUB, at.effects);
    expect((await readWork(at.root)).records.get(work)).toMatchObject({ with: party(at.juno) });
  });

  it("is not finished while a question waits and no open conversation is above it", async () => {
    // Once the conversation is gone its agent is gone, and no answer reaches it (Bora, #1296).
    const at = await setup();
    await markHostedWorkspaceRetired(hostedLaunchRecordsPath(at.environment), CONVERSATION, now());
    const work = await at.give();
    await at.move((ledger) =>
      askWork(ledger, { itemId: work, by: party(at.orin, SUB), to: OWNER, changedFiles: false }),
    );
    expect((await readWork(at.root)).records.get(work)).toMatchObject({
      with: { kind: "owner" },
      question: true,
    });
    await at.note();
    expect(await at.doneAt()).toBeUndefined();
    await expect(at.close()).rejects.toMatchObject({ code: "conversation_not_finished" });
  });

  it("is not finished while the owner's stop holds its work", async () => {
    const at = await setup();
    await toOwner(at, true);
    await at.note();
    expect(await at.doneAt()).toBeUndefined();
    await expect(at.close()).rejects.toMatchObject({ code: "conversation_not_finished" });
  });

  it("is closed, with what brings it back, and its branch keeps the commits", async () => {
    const at = await setup();
    await writeFile(resolve(at.worktree, "parser.txt"), "parser");
    at.git(at.worktree, "add", ".");
    at.git(at.worktree, "commit", "-q", "-m", "parser");
    await finished(at);
    await at.close();
    const reading = await at.report();
    const [closed] = reading.status === "read" ? reading.report.removed : [];
    expect(closed).toMatchObject({ workspaceId: SUB, projectId: at.projectId });
    // The command it names brings everything back.
    execFileSync("sh", ["-c", closed!.restore[0]!]);
    expect(await readFile(resolve(at.worktree, "parser.txt"), "utf8")).toBe("parser");
  });

  it("comes back also after its branch is gone and Git has cleaned up", async () => {
    const at = await setup();
    await writeFile(resolve(at.worktree, "parser.txt"), "parser");
    at.git(at.worktree, "add", "parser.txt");
    at.git(at.worktree, "commit", "-q", "-m", "parser");
    await finished(at);
    await at.close();
    at.git(at.root, "branch", "-q", "-D", "lervo/sub-abcdef");
    at.git(at.root, "reflog", "expire", "--expire=now", "--all");
    at.git(at.root, "gc", "-q", "--prune=now");
    const reading = await at.report();
    const [closed] = reading.status === "read" ? reading.report.removed : [];
    execFileSync("sh", ["-c", closed!.restore[0]!]);
    expect(await readFile(resolve(at.worktree, "parser.txt"), "utf8")).toBe("parser");
  });

  it("leaves what brings it back when the program is killed right after a worktree went", async () => {
    const at = await setup();
    await writeFile(resolve(at.worktree, "parser.txt"), "parser");
    at.git(at.worktree, "add", "parser.txt");
    at.git(at.worktree, "commit", "-q", "-m", "parser");
    await finished(at);
    const child = spawn(
      process.execPath,
      [
        "--no-warnings",
        "--import",
        pathToFileURL(hooks).href,
        "--input-type=module",
        "-e",
        KILLED,
        at.root,
        at.worktree,
        pathToFileURL(resolve(import.meta.dirname, "../src")).href,
      ],
      { env: { ...process.env, ...at.environment }, stdio: ["ignore", "pipe", "inherit"] },
    );
    await new Promise<void>((settle, fail) => {
      child.stdout.on("data", (text: Buffer) => text.includes("removed") && settle());
      child.on("exit", (code) => fail(new Error(`ended early: ${code}`)));
    });
    const ended = new Promise((settle) => child.on("exit", settle));
    child.kill("SIGKILL");
    await ended;
    expect(at.git(at.root, "worktree", "list")).not.toContain(at.worktree);
    const reading = await at.report();
    const [left] = reading.status === "read" ? reading.report.removed : [];
    expect(left).toMatchObject({ workspaceId: SUB, worktrees: [{ path: at.worktree }] });
    execFileSync("sh", ["-c", left!.restore[0]!]);
    expect(await readFile(resolve(at.worktree, "parser.txt"), "utf8")).toBe("parser");
  }, 60_000);

  it("takes the record back when the worktree was not removed after all", async () => {
    const at = await setup();
    await finished(at);
    at.effects.removeWorktree = async () => {
      throw new Error("git refused");
    };
    expect(await at.close()).toMatchObject({ worktree: "kept" });
    const reading = await at.report();
    expect(reading.status === "read" && reading.report).toMatchObject({
      removed: [],
      kept: [{ workspaceId: SUB, closed: true, reason: "not_removed" }],
    });
    expect(at.git(at.root, "for-each-ref", "refs/lervo/closed/")).toBe("");
  });

  it("carries Lervo's own files out before its worktree goes, and brings them back with it", async () => {
    const at = await setup();
    await writeFile(resolve(at.root, ".git/info/exclude"), ".lervo/\n");
    const current = resolve(at.worktree, ".lervo/state/workstreams/current.json");
    await mkdir(dirname(current), { recursive: true });
    await writeFile(current, '{"title":"Parser"}');
    await finished(at);
    expect(await at.close()).toMatchObject({ worktree: "removed" });
    const reading = await at.report();
    const [closed] = reading.status === "read" ? reading.report.removed : [];
    const kept = closed!.worktrees[0]!.lervoFiles!;
    expect(kept.startsWith(closedWorktreeFilesDirectory(at.environment))).toBe(true);
    expect(await readFile(resolve(kept, ".lervo/state/workstreams/current.json"), "utf8")).toBe(
      '{"title":"Parser"}',
    );
    execFileSync("sh", ["-c", closed!.restore[0]!]);
    expect(await readFile(current, "utf8")).toBe('{"title":"Parser"}');
  });

  it("keeps each commit only its reflog reached, and lets go of it with the record", async () => {
    const at = await setup();
    await writeFile(resolve(at.worktree, "draft.txt"), "draft");
    at.git(at.worktree, "add", "draft.txt");
    at.git(at.worktree, "commit", "-q", "-m", "draft");
    const draft = at.git(at.worktree, "rev-parse", "HEAD");
    at.git(at.worktree, "reset", "-q", "--hard", "HEAD~1");
    await finished(at);
    expect(await at.close()).toMatchObject({ worktree: "removed" });
    const reading = await at.report();
    const [closed] = reading.status === "read" ? reading.report.removed : [];
    const [ref] = closed!.worktrees[0]!.commitRefs!;
    expect(at.git(at.root, "rev-parse", ref!)).toBe(draft);
  });

  it("puts Lervo's own files back when the worktree was not removed after all", async () => {
    const at = await setup();
    await writeFile(resolve(at.root, ".git/info/exclude"), ".lervo/\n");
    const current = resolve(at.worktree, ".lervo/state/workstreams/current.json");
    await mkdir(dirname(current), { recursive: true });
    await writeFile(current, "{}");
    await finished(at);
    at.effects.removeWorktree = async () => {
      throw new Error("git refused");
    };
    expect(await at.close()).toMatchObject({ worktree: "kept" });
    expect(await readFile(current, "utf8")).toBe("{}");
    await expect(
      readFile(resolve(closedWorktreeFilesDirectory(at.environment), SUB)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("stays when work comes in after the first check", async () => {
    const at = await setup();
    await finished(at);
    const { inUse } = at.effects;
    let given = false;
    at.effects.inUse = async (worktree) => {
      if (!given) {
        given = true;
        await at.owner();
        await at.give("Late work");
      }
      return inUse(worktree);
    };
    await expect(at.close()).rejects.toMatchObject({ code: "conversation_not_finished" });
    expect(at.git(at.root, "worktree", "list")).toContain(at.worktree);
  });

  it("closes with what Git ignores carried out, whatever it is", async () => {
    const at = await setup();
    await writeFile(resolve(at.root, ".git/info/exclude"), ".env\ndist/\n");
    await writeFile(resolve(at.worktree, ".env"), "SECRET=1");
    await mkdir(resolve(at.worktree, "dist"));
    await writeFile(resolve(at.worktree, "dist/index.js"), "built");
    await finished(at);
    expect(await at.close()).toMatchObject({ worktree: "removed" });
    expect(at.git(at.root, "worktree", "list")).not.toContain(at.worktree);
    const reading = await at.report();
    const [closed] = reading.status === "read" ? reading.report.removed : [];
    const kept = closed!.worktrees[0]!.lervoFiles!;
    expect(await readFile(resolve(kept, ".env"), "utf8")).toBe("SECRET=1");
    expect(await readFile(resolve(kept, "dist/index.js"), "utf8")).toBe("built");
  });

  it("closes and leaves a worktree that holds another repository, until its folder is gone", async () => {
    const at = await setup();
    await writeFile(resolve(at.root, ".git/info/exclude"), "copy/\n");
    await mkdir(resolve(at.worktree, "copy/.git"), { recursive: true });
    await finished(at);
    expect(await at.close()).toMatchObject({ worktree: "kept" });
    expect(await readdir(resolve(at.worktree, "copy"))).toEqual([".git"]);
    const left = await at.report();
    expect(left.status === "read" && left.report).toMatchObject({
      removed: [],
      kept: [{ workspaceId: SUB, closed: true, reason: "ignored_files", path: at.worktree }],
    });
    await rm(at.worktree, { recursive: true });
    const gone = await presentCleanupReport(conversationCleanupReportPath(at.environment));
    expect(gone.status === "read" && gone.report.kept).toEqual([]);
  });

  it("is closed again at the next start once what kept its worktree is gone", async () => {
    const at = await setup();
    await writeFile(resolve(at.root, ".git/info/exclude"), "copy/\n");
    await mkdir(resolve(at.worktree, "copy/.git"), { recursive: true });
    await finished(at);
    expect(await at.close()).toMatchObject({ worktree: "kept" });
    const reportPath = conversationCleanupReportPath(at.environment);
    const again = () => retireHostedWorkspace(SUB, at.effects, { finished: true, again: true });
    const retry = { reportPath, state: worktreeState, close: again };
    // Still there: nothing is tried.
    expect(await retryLeftWorktrees(retry)).toEqual({ closedAgain: [], refused: [] });
    expect(at.git(at.root, "worktree", "list")).toContain(at.worktree);
    await rm(resolve(at.worktree, "copy"), { recursive: true });
    expect(await retryLeftWorktrees(retry)).toEqual({ closedAgain: [SUB], refused: [] });
    expect(at.git(at.root, "worktree", "list")).not.toContain(at.worktree);
    const reading = await at.report();
    expect(reading.status === "read" && reading.report.removed).toMatchObject([
      { workspaceId: SUB, worktrees: [{ path: at.worktree }] },
    ]);
  });

  it("stays listed as closed, and is tried again, when a close again is refused", async () => {
    const at = await setup();
    await writeFile(resolve(at.root, ".git/info/exclude"), "copy/\n");
    await mkdir(resolve(at.worktree, "copy/.git"), { recursive: true });
    await finished(at);
    expect(await at.close()).toMatchObject({ worktree: "kept" });
    await rm(resolve(at.worktree, "copy"), { recursive: true });
    const reportPath = conversationCleanupReportPath(at.environment);
    const options = { finished: true, again: true, leaveWaitMs: 0 };
    const again = () => retireHostedWorkspace(SUB, at.effects, options);
    const retry = { reportPath, state: worktreeState, close: again };
    const listed = async () => {
      const reading = await at.report();
      return reading.status === "read" ? reading.report.kept : [];
    };
    const before = await listed();
    // The owner has the folder open in a terminal.
    const { inUse } = at.effects;
    at.effects.inUse = async () => true;
    expect(await retryLeftWorktrees(retry)).toEqual({ closedAgain: [], refused: [SUB] });
    expect(await listed()).toEqual(before);
    expect(before).toMatchObject([{ workspaceId: SUB, closed: true, reason: "ignored_files" }]);
    // A repository that comes in after the check keeps the worktree, and the conversation closed.
    at.effects.inUse = async (worktree) => {
      await mkdir(resolve(at.worktree, "copy/.git"), { recursive: true });
      return inUse(worktree);
    };
    expect(await retryLeftWorktrees(retry)).toEqual({ closedAgain: [SUB], refused: [] });
    expect(at.git(at.root, "worktree", "list")).toContain(at.worktree);
    expect(await listed()).toMatchObject([{ workspaceId: SUB, closed: true }]);
    // Next start, once nothing keeps it.
    at.effects.inUse = inUse;
    await rm(resolve(at.worktree, "copy"), { recursive: true });
    expect(await retryLeftWorktrees(retry)).toEqual({ closedAgain: [SUB], refused: [] });
    expect(at.git(at.root, "worktree", "list")).not.toContain(at.worktree);
  });

  it("carries out an ignored file that came in after the first look", async () => {
    const at = await setup();
    await writeFile(resolve(at.root, ".git/info/exclude"), ".env\n");
    await finished(at);
    const { inUse } = at.effects;
    at.effects.inUse = async (worktree) => {
      await writeFile(resolve(at.worktree, ".env"), "late");
      return inUse(worktree);
    };
    expect(await at.close()).toMatchObject({ worktree: "removed" });
    const reading = await at.report();
    const [closed] = reading.status === "read" ? reading.report.removed : [];
    const kept = closed!.worktrees[0]!.lervoFiles!;
    expect(await readFile(resolve(kept, ".env"), "utf8")).toBe("late");
  });

  it("is tried again once what kept it open is gone and a record changes, with no clock", async () => {
    const at = await setup();
    await finished(at);
    const first = await at.doneAt();
    await writeFile(resolve(at.worktree, "draft.txt"), "draft");
    await expect(at.close()).rejects.toBeDefined();
    const kept = await at.report();
    expect(kept.status === "read" && kept.report.kept).toMatchObject([
      { workspaceId: SUB, closed: false, reason: "uncommitted_changes" },
    ]);
    // Still there: nothing to try again.
    await at.note();
    expect(await at.doneAt()).toBe(first);
    await rm(resolve(at.worktree, "draft.txt"));
    await new Promise((done) => setTimeout(done, 5));
    await at.note();
    expect(await at.doneAt()).not.toBe(first);
    await at.close();
    const after = await at.report();
    expect(after.status === "read" && after.report).toMatchObject({
      kept: [],
      removed: [{ workspaceId: SUB }],
    });
  });

  it("is not closed when the owner opened it, when it had no record, or when nothing can be recorded", async () => {
    const at = await setup();
    await expect(at.close()).rejects.toMatchObject({ code: "conversation_not_finished" });
    await expect(
      retireHostedWorkspace(CONVERSATION, at.effects, { finished: true }),
    ).rejects.toMatchObject({ code: "conversation_not_finished" });
    await finished(at);
    const path = conversationCleanupReportPath(at.environment);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{ not json", { mode: 0o600 });
    await expect(at.close()).rejects.toMatchObject({ code: "conversation_not_recorded" });
    expect(at.git(at.root, "worktree", "list")).toContain(at.worktree);
    expect(at.git(at.root, "for-each-ref", "refs/lervo/closed/")).toBe("");
  });

  it("is noted by the command that ends its last work", async () => {
    const at = await setup();
    const work = await at.give();
    await at.finish(work, party(at.orin, SUB));
    const session = io(at.root);
    expect(
      await runWorkCommand(["drop", work], session.value, { ...process.env, ...caller(at.juno) }),
      session.stderr.join(""),
    ).toBe(0);
    expect(await at.doneAt()).toBeDefined();
  });
});

describe("removing a conversation by its owner (ADR-0867)", () => {
  /** Another repository in a directory Git ignores, with work nobody committed. */
  async function withNestedRepository(at: Awaited<ReturnType<typeof setup>>) {
    const nested = resolve(at.worktree, "copies", "task");
    await mkdir(nested, { recursive: true });
    await writeFile(resolve(at.worktree, "copies", ".gitignore"), "*\n");
    at.git(nested, "init", "-q");
    await writeFile(resolve(nested, "only-copy.txt"), "not committed");
    return nested;
  }

  it("removes nothing while an ignored repository holds uncommitted work", async () => {
    const at = await setup();
    const nested = await withNestedRepository(at);
    expect(at.git(at.worktree, "status", "--porcelain")).toBe("");
    const refusal = {
      code: "workspace_holds_only_copy",
      details: { workspaceId: SUB, reason: "ignored_files", path: at.worktree },
    };
    await expect(retireHostedWorkspace(SUB, at.effects)).rejects.toMatchObject(refusal);
    // With its changes too, and no copy of them is made first.
    await writeFile(resolve(at.worktree, "new.txt"), "new");
    const effects = { ...at.effects, keepChanges: hostedWorkspaceRetireEffects().keepChanges };
    await expect(
      retireHostedWorkspace(SUB, effects, { discardChanges: true }),
    ).rejects.toMatchObject(refusal);
    expect(await readFile(resolve(nested, "only-copy.txt"), "utf8")).toBe("not committed");
    expect(at.git(at.root, "for-each-ref", "refs/lervo/retired-changes/")).toBe("");
    expect(await at.report()).not.toMatchObject({ report: { removed: [{ workspaceId: SUB }] } });
  });

  it("keeps what Git ignores for as long as a finished close does", async () => {
    const at = await setup();
    await mkdir(resolve(at.worktree, "local"));
    await writeFile(resolve(at.worktree, "local", ".gitignore"), "*\n");
    await writeFile(resolve(at.worktree, "local", ".env"), "KEY=1");
    await retireHostedWorkspace(SUB, at.effects);
    expect(at.git(at.root, "worktree", "list")).not.toContain(at.worktree);
    const report = await at.report();
    const [removed] = report.status === "read" ? report.report.removed : [];
    expect(removed).toMatchObject({ workspaceId: SUB });
    // The command the report gives brings the file back.
    execFileSync("sh", ["-c", removed!.restore[0]!]);
    expect(await readFile(resolve(at.worktree, "local", ".env"), "utf8")).toBe("KEY=1");
  });
});

describe("where work goes when its conversation or agent goes (ADR-0700)", () => {
  it("goes back to whoever asked for it when the owner removes the conversation", async () => {
    const at = await setup();
    const work = await at.give();
    await retireHostedWorkspace(SUB, at.effects);
    const ledger = await readWork(at.root);
    expect(ledger.records.get(work)).toMatchObject({ state: "open", with: party(at.juno) });
    expect(conversationWorkFinished(ledger, SUB, null)).toBe(false);
    // Nothing is given to the one that is gone.
    await expect(at.give("Another")).rejects.toThrow("work_worker_gone");
  });

  it("goes to the owner whichever of a conversation's agents is removed first", async () => {
    const at = await setup();
    const work = await at.give();
    const inner = (agentId: string) => party(agentId, SUB);
    await at
      .move((ledger) =>
        assignWork(ledger, {
          itemId: `pli_${"9".repeat(24)}`,
          by: inner(at.orin),
          to: inner(at.juno),
          parentId: work,
          title: "Inside",
          doneWhen: "done",
          after: [],
          now: now(),
        }),
      )
      .catch((error: Error) => expect(error.message).toBe("work_upward"));
    const ledger = await readWork(at.root);
    const lead = inner(at.orin);
    const parties = [inner(at.orin), inner(at.juno), party(at.juno)].map((item) => ({
      party: item,
      lead,
    }));
    const endings = [parties, [...parties].reverse()].map((order) => {
      const move = retireParties(ledger, order);
      const after = move.ok ? foldWorkLedger(move.events, ledger) : ledger;
      return [...after.records.values()].map(({ itemId, with: whose, requester }) => ({
        itemId,
        with: whose,
        requester,
      }));
    });
    expect(endings[0]).toEqual(endings[1]);
    expect(endings[0]!.every((record) => record.with.kind === "owner")).toBe(true);
  });

  it("goes to the owner when everyone who asked is gone with it", async () => {
    const at = await setup();
    const work = await at.give();
    await retireHostedWorkspace(CONVERSATION, at.effects);
    const { records } = await readWork(at.root);
    expect(records.get(work)).toMatchObject({ requester: { kind: "owner" } });
    expect(records.get(ROOT_ITEM)).toMatchObject({ with: { kind: "owner" } });
  });

  it("is in no list of open conversations once the owner removed it", async () => {
    const at = await setup();
    await finished(at);
    await writeFile(resolve(at.worktree, "draft.txt"), "draft");
    await expect(at.close()).rejects.toBeDefined();
    await rm(resolve(at.worktree, "draft.txt"));
    await retireHostedWorkspace(SUB, at.effects);
    const reading = await at.report();
    expect(reading.status === "read" && reading.report.kept).toEqual([]);
  });

  it("goes back when its agent is retired, in every conversation at once", async () => {
    const at = await setup();
    const work = await at.give();
    const retired = io(at.root);
    const listed = io(at.root);
    await runAgentCommand(["list", "--json"], listed.value);
    const { agents } = JSON.parse(listed.stdout.join("")) as {
      agents: { agentId: string; revision: number }[];
    };
    const { revision } = agents.find(({ agentId }) => agentId === at.orin)!;
    const status = ["status", "--agent", at.orin, "--status", "retired"];
    expect(
      await runAgentCommand([...status, "--revision", String(revision), "--write"], retired.value),
      retired.stderr.join(""),
    ).toBe(0);
    expect((await readWork(at.root)).records.get(work)).toMatchObject({ with: party(at.juno) });
    // Retired again, it hands on what is left and refuses nothing.
    const again = io(at.root);
    expect(
      await runAgentCommand([...status, "--revision", String(revision), "--write"], again.value),
      again.stderr.join(""),
    ).toBe(0);
    expect(again.stdout.join("")).toContain("its work is handed on");
  });

  it("hands a retired agent's work on at the second try when the first could not", async () => {
    const at = await setup();
    const work = await at.give();
    const listed = io(at.root);
    await runAgentCommand(["list", "--json"], listed.value);
    const { agents } = JSON.parse(listed.stdout.join("")) as {
      agents: { agentId: string; revision: number }[];
    };
    const { revision } = agents.find(({ agentId }) => agentId === at.orin)!;
    // The agent was retired, and the program ended before its work was handed on.
    await changeAgentStatus({
      repositoryRoot: at.root,
      agentId: at.orin,
      expectedRevision: revision,
      status: "retired",
    });
    expect((await readWork(at.root)).records.get(work)).toMatchObject({
      with: party(at.orin, SUB),
    });
    const retire = ["status", "--agent", at.orin, "--status", "retired", "--write", "--revision"];
    const again = io(at.root);
    expect(
      await runAgentCommand([...retire, String(revision)], again.value),
      again.stderr.join(""),
    ).toBe(0);
    expect((await readWork(at.root)).records.get(work)).toMatchObject({ with: party(at.juno) });
  });

  it("moves nothing in a repository whose records are not on", async () => {
    const { root } = await repository(21);
    const environment = { LERVO_USER_STATE_DIRECTORY: sessionStateDirectory() };
    await conversationClosingEffects(environment).leave(
      root,
      { workspaceId: CONVERSATION, projectId: "prj_a", branch: "lervo/a" },
      false,
    );
    expect((await readWork(root)).records.size).toBe(0);
  });
});

describe("an agent's names that called nobody (ADR-0700, decided 2026-12-02)", () => {
  it("go with the agent's side of a conversation that has no record, when it is removed", () => {
    const kept: WorkAgent = { kind: "agent", agentId: "agt_juno", workspaceId: "wsp_room" };
    const move = withTurnNames({ ok: true, itemId: "", events: [] }, foldWorkLedger([]), {
      agent: kept,
      named: ["agt_orin"],
      itemId: null,
      providerSessionDigest: null,
    });
    const ledger = foldWorkLedger(move.ok ? move.events : []);
    expect(conversationParties(ledger, "wsp_room")).toEqual([kept]);
    expect(agentParties(ledger, "agt_juno")).toEqual([kept]);
    const lead: WorkAgent = { ...kept, agentId: "agt_yuna" };
    const retired = retireParties(ledger, [{ party: kept, lead }]);
    expect(foldWorkLedger(retired.ok ? retired.events : [], ledger).unbacked.size).toBe(0);
  });
});
