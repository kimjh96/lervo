import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  assignWork,
  finishWork,
  foldWorkLedger,
  ownerWrote,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { openProjectStorage } from "@lervo/project-storage";
import { moveWork } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { conversationClosingEffects } from "../src/conversation-closing.js";
import {
  readConversationCleanupReport,
  conversationCleanupReportPath,
} from "../src/conversation-cleanup-report.js";
import { noteFinishedConversations } from "../src/conversation-finished.js";
import { conversationWorkFinished, readWork, retireParties } from "../src/conversation-work.js";
import {
  hostedConversationProfilesPath,
  readHostedConversationProfiles,
} from "../src/hosted-conversation-profiles.js";
import {
  hostedLaunchRecordsPath,
  latestHostedLaunch,
  recordHostedLaunch,
} from "../src/hosted-launch-records.js";
import {
  retireHostedWorkspace,
  type WorkspaceRetireEffects,
} from "../src/hosted-workspace-retire.js";
import { runWorkCommand } from "../src/work-command.js";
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
  await move((ledger) =>
    ownerWrote(ledger, {
      agent: party(juno),
      itemId: ROOT_ITEM,
      title: "The owner's message",
      startsTurn: true,
      now: now(),
    }),
  );
  const give = (title = "Write the parser") =>
    move((ledger) =>
      assignWork(ledger, {
        itemId: `pli_${Buffer.from(title).toString("hex").padEnd(24, "0").slice(0, 24)}`,
        by: party(juno),
        to: party(orin, SUB),
        turnItemId: ROOT_ITEM,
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
    repositoryRoot: async () => root,
    worktreeOf: async (_root, branch) => (branch === "lervo/sub-abcdef" ? worktree : null),
    inUse: async () => false,
    hasChanges: async (path) => git(path, "status", "--porcelain") !== "",
    keepChanges: async () => {
      throw new Error("not asked for");
    },
    removeWorktree: async (_root, path) => void git(root, "worktree", "remove", path),
    branchExists: async () => true,
    branchMerged: async () => false,
    deleteBranch: async () => undefined,
    removeSessionSettings: async () => undefined,
    markRetired: async () => undefined,
    conversation: {
      assertRetirable: async () => undefined,
      worktreeOf: async () => null,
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

  it("stays with the reason when something could be lost, and leaves the list once closed", async () => {
    const at = await setup();
    await writeFile(resolve(at.root, ".git/info/exclude"), ".env\n");
    await writeFile(resolve(at.worktree, ".env"), "SECRET=1");
    await finished(at);
    await expect(at.close()).rejects.toMatchObject({ code: "conversation_kept" });
    expect(await readFile(resolve(at.worktree, ".env"), "utf8")).toBe("SECRET=1");
    const kept = await at.report();
    expect(kept.status === "read" && kept.report.kept).toMatchObject([
      { workspaceId: SUB, reason: "ignored_files", path: at.worktree },
    ]);
    await rm(resolve(at.worktree, ".env"));
    await at.close();
    const after = await at.report();
    expect(after.status === "read" && after.report).toMatchObject({
      kept: [],
      removed: [{ workspaceId: SUB }],
    });
  });

  it("stays when a file comes in after the first check", async () => {
    const at = await setup();
    await writeFile(resolve(at.root, ".git/info/exclude"), ".env\n");
    await finished(at);
    const { inUse } = at.effects;
    // Between the first check and the removal, such as a process that was still leaving.
    at.effects.inUse = async (worktree) => {
      await writeFile(resolve(at.worktree, ".env"), "late");
      return inUse(worktree);
    };
    await expect(at.close()).rejects.toMatchObject({ code: "conversation_kept" });
    expect(await readFile(resolve(at.worktree, ".env"), "utf8")).toBe("late");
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
    await expect(at.close()).rejects.toMatchObject({ code: "conversation_not_finished" });
    expect(at.git(at.root, "worktree", "list")).toContain(at.worktree);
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

describe("where work goes when its conversation or agent goes (ADR-0700)", () => {
  it("goes back to whoever asked for it when the owner removes the conversation", async () => {
    const at = await setup();
    const work = await at.give();
    await retireHostedWorkspace(SUB, at.effects);
    const ledger = await readWork(at.root);
    expect(ledger.records.get(work)).toMatchObject({ state: "open", with: party(at.juno) });
    expect(conversationWorkFinished(ledger, SUB)).toBe(false);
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
          turnItemId: work,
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
    const ledger = await readWork(at.root);
    expect(ledger.records.get(work)).toMatchObject({ with: party(at.juno) });
  });

  it("moves nothing in a repository whose records are not on", async () => {
    const { root } = await repository(21);
    const environment = { LERVO_USER_STATE_DIRECTORY: sessionStateDirectory() };
    await conversationClosingEffects(environment).leave(root, CONVERSATION);
    expect((await readWork(root)).records.size).toBe(0);
  });
});
