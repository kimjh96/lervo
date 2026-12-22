import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { confirmDocumentFreshnessSuspicion } from "../../../packages/repository-knowledge/src/document-freshness-confirmation.js";
import { readDocumentFreshnessUncheckedStore } from "../../../packages/repository-knowledge/src/document-freshness-suspicion-store.js";
import { refreshRelationWeb } from "../../../packages/repository-knowledge/src/relation-web-refresh.js";
import { RELATION_WEB_STATE_PATH } from "../../../packages/repository-knowledge/src/relation-web-store.js";
import { WorkDeadlineExceededError } from "../../../packages/repository-knowledge/src/work-deadline.js";

import {
  freshnessContextBeforeCommit,
  freshnessNoticeAtCommit,
} from "../src/knowledge-freshness-gate.js";
import { runKnowledgeFreshness } from "../src/knowledge-freshness-command.js";
import {
  terminalEventDraft,
  unmanagedTerminalCoordinates,
} from "../src/terminal-event-coordinates.js";
import {
  freshnessBlockAtStop,
  freshnessConfirmationTurn,
  freshnessOpenAtDeclaration,
  freshnessTurnChange,
  settleFreshnessAtReenteredStop,
} from "../src/terminal-freshness-turn-end.js";
import { knowledgeReading } from "../src/terminal-knowledge-reading.js";
import { openTerminalTurn } from "../src/terminal-open-turns.js";
import { prepareTerminalPromptContext } from "../src/terminal-prompt-context.js";
import {
  readPreparedRepositorySnapshot,
  writePreparedRepositorySnapshot,
} from "../src/terminal-prepared-snapshot.js";
import { captureTerminalRepositorySnapshot } from "../src/terminal-repository-snapshot.js";

let turns = 0;

/** Starts a turn as the prompt hook does: its time and the checkout's bytes then. */
async function startTurn(root: string): Promise<{ observationId: string; turnStartedAt: Date }> {
  // A second's gap keeps the reflog's whole-second times of earlier commits outside the turn.
  await new Promise((done) => setTimeout(done, 1100));
  const observationId = `tobs_freshnessturn${String((turns += 1)).padStart(3, "0")}`;
  await writePreparedRepositorySnapshot(root, {
    schemaVersion: 1,
    observationId,
    ...(await captureTerminalRepositorySnapshot(root)),
  });
  return { observationId, turnStartedAt: new Date() };
}

/** Records the prompt of `turn` for a Claude session as the prompt hook does: its event and marker. */
async function openSessionTurn(
  root: string,
  providerSessionId: string,
  turn: { observationId: string; turnStartedAt: Date },
  /** The provider that recorded the prepared context; the marker is always the Claude session's. */
  contextProvider: "claude" | "codex" = "claude",
): Promise<void> {
  const coordinates = unmanagedTerminalCoordinates("claude", {
    event: "UserPromptSubmit",
    providerSessionId,
    providerTurnId: null,
    stopHookActive: false,
  });
  const openedAt = turn.turnStartedAt.toISOString();
  const storage = await openProjectStorage(root);
  let contextEventId: string;
  try {
    contextEventId = storage.events.append(
      terminalEventDraft({
        projectId: storage.manifest.projectId,
        provider: contextProvider,
        coordinates,
        type: "terminal.context.prepared",
        occurredAt: openedAt,
        payload: {
          observationId: turn.observationId,
          executionMode: "unmanaged",
          providerSessionDigest: coordinates.providerSessionDigest,
          providerTurnDigest: null,
          sourceSnapshotId: `ksnap_${"a".repeat(24)}`,
          queryDigest: sha256("query digest"),
          contextHash: sha256("compact prompt"),
          recommendationCount: 0,
          loadedDocuments: [],
        },
      }),
    ).event.eventId;
  } finally {
    await storage.close();
  }
  await openTerminalTurn(root, {
    provider: "claude",
    providerSessionDigest: coordinates.providerSessionDigest,
    providerTurnDigest: null,
    contextEventId,
    openedAt,
  });
}

/** Runs `lervo knowledge freshness <args>` in `root` with the environment the test stubbed. */
async function freshnessCommand(root: string, args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runKnowledgeFreshness(args, {
    cwd: root,
    stdout: (message: string) => out.push(message),
    stderr: (message: string) => err.push(message),
  });
  return { code, out: out.join(""), err: err.join("") };
}

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-end-cli-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_turnendcli" }));
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  await write("src/runtime.ts", "export const alive = true;\n");
  await write("docs/specs/runtime.md", "# Runtime\n\nSee `src/runtime.ts`.\n");
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  expect((await refreshRelationWeb(root, { commands: [], now: new Date() })).status).toBe(
    "current",
  );
  return { root, git, write };
}

describe("ADR-0716 turn change at Stop", () => {
  it("lists the commits the turn made and every path it wrote, but nothing a merge brought", async () => {
    const repo = await repository();
    const start = repo.git("rev-parse", "HEAD");
    repo.git("checkout", "-q", "-b", "other");
    await repo.write("other/elsewhere.txt", "other work\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "other work");
    repo.git("checkout", "-q", "main");
    const turn = await startTurn(repo.root);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "change the runtime");
    const code = repo.git("rev-parse", "HEAD");
    repo.git("merge", "-q", "--no-ff", "-m", "merge other work", "other");
    await repo.write("notes.txt", "not yet committed\n");
    const prepared = await readPreparedRepositorySnapshot(repo.root, turn.observationId);
    const change = await freshnessTurnChange(repo.root, turn.turnStartedAt, prepared!);
    expect(change).toMatchObject({
      baseRevision: start,
      authoredPaths: ["notes.txt", "src/runtime.ts"],
    });
    expect(change?.createdCommits).toContain(code);
    expect(change?.authoredPaths).not.toContain("other/elsewhere.txt");
  });

  it("reads no more of the turn's change once its deadline passed (pli_0112a7d7)", async () => {
    const repo = await repository();
    const turn = await startTurn(repo.root);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "change the runtime");
    const prepared = await readPreparedRepositorySnapshot(repo.root, turn.observationId);
    await expect(
      freshnessTurnChange(repo.root, turn.turnStartedAt, prepared!, performance.now() - 1),
    ).rejects.toBeInstanceOf(WorkDeadlineExceededError);
  });

  it("names the living documents the turn leaves suspect for the declaration, writing nothing", async () => {
    const repo = await repository();
    const turn = await startTurn(repo.root);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "change the runtime");
    expect(
      await freshnessOpenAtDeclaration({ workingDirectory: repo.root, ...turn, now: new Date() }),
    ).toEqual({ documents: ["docs/specs/runtime.md"], unchecked: null });
  });

  it("lets a confirmation answer a suspicion the declaration found before any Stop recorded it (pli_1cef0c26)", async () => {
    const repo = await repository();
    const turn = await startTurn(repo.root);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "change the runtime");
    const declare = () =>
      freshnessOpenAtDeclaration({ workingDirectory: repo.root, ...turn, now: new Date() });
    expect((await declare()).documents).toEqual(["docs/specs/runtime.md"]);
    const confirm = (confirmationTurn?: Awaited<ReturnType<typeof freshnessConfirmationTurn>>) =>
      confirmDocumentFreshnessSuspicion({
        root: repo.root,
        documentPath: "docs/specs/runtime.md",
        sessionDigest: "sha256:session-1",
        ...(typeof confirmationTurn === "object" && confirmationTurn !== null
          ? { turn: confirmationTurn }
          : {}),
        now: new Date(),
      });
    // Nothing recorded the turn's suspicion, so only the turn can answer it.
    expect(await confirm()).toEqual({ status: "not_suspect" });
    const confirmationTurn = await freshnessConfirmationTurn({
      workingDirectory: repo.root,
      ...turn,
    });
    expect(confirmationTurn).toMatchObject({ turnStartedAt: turn.turnStartedAt });
    expect(await confirm(confirmationTurn)).toMatchObject({ status: "confirmed" });
    expect(await declare()).toEqual({ documents: [], unchecked: null });
    expect(
      await freshnessBlockAtStop({
        workingDirectory: repo.root,
        providerSessionId: "session-1",
        ...turn,
        now: new Date(),
      }),
    ).toBeNull();
  });

  it("reports store_unavailable, never no turn, when the turn's checkout cannot be resolved", async () => {
    const outside = await mkdtemp(resolve(tmpdir(), "lervo-turn-end-outside-"));
    roots.push(outside);
    expect(
      await freshnessConfirmationTurn({
        workingDirectory: outside,
        observationId: "obs_unresolved",
        turnStartedAt: new Date(),
      }),
    ).toBe("store_unavailable");
  });

  it("never holds a later turn to a change an earlier turn left uncommitted", async () => {
    const repo = await repository();
    // Turn 1 changes the runtime and leaves it uncommitted.
    await startTurn(repo.root);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    // Turn 2 starts here and writes nothing.
    const turn = await startTurn(repo.root);
    expect(
      await freshnessOpenAtDeclaration({ workingDirectory: repo.root, ...turn, now: new Date() }),
    ).toEqual({ documents: [], unchecked: null });
    expect(
      await freshnessBlockAtStop({
        workingDirectory: repo.root,
        providerSessionId: "session-2",
        ...turn,
        now: new Date(),
      }),
    ).toBeNull();
  });

  it("tells the session's next turn which documents its last turn left suspect", async () => {
    const repo = await repository();
    const turn = await startTurn(repo.root);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "change the runtime");
    const stop = { workingDirectory: repo.root, providerSessionId: "session-1", now: new Date() };
    expect(await freshnessBlockAtStop({ ...stop, ...turn })).toContain("docs/specs/runtime.md");
    await settleFreshnessAtReenteredStop(stop);
    const next = (providerSessionId: string) =>
      prepareTerminalPromptContext({
        root: repo.root,
        provider: "claude",
        prompt: "Continue",
        observationId: "tobs_freshnessnextturn",
        providerSessionId,
        workspaceBinding: null,
        timing: {
          measure: async (_id, run) => run(),
          measureChild: async (_id, _parent, run) => run(),
          finalize: () => null,
        },
        recordQuality: false,
      });
    expect((await next("session-1")).additionalContext).toContain(
      "Lervo: docs/specs/runtime.md is still suspect (names src/runtime.ts); update it in this work or run lervo knowledge freshness confirm docs/specs/runtime.md.",
    );
    expect((await next("session-2")).additionalContext).not.toContain("still suspect");
  });
});

describe("the commit gate's misses at Stop (pli_a46381fb)", () => {
  /** A turn whose commits each miss the gate's check, as a check without time left records it. */
  async function missingTurn() {
    const repo = await repository();
    const turn = await startTurn(repo.root);
    const commit = async (path: string, content: string, ...more: string[]) => {
      await repo.write(path, content);
      repo.git("add", path);
      await freshnessNoticeAtCommit({
        workingDirectory: repo.root,
        now: new Date(),
        // Git could not list the paths, so the gate checks nothing.
        listPaths: () => Promise.reject(new Error("no listing")),
      });
      repo.git("commit", "-q", "-m", `write ${path}`, ...more);
      return repo.git("rev-parse", "HEAD");
    };
    const stop = async () => {
      await freshnessBlockAtStop({
        workingDirectory: repo.root,
        providerSessionId: "session-1",
        ...turn,
        now: new Date(),
      });
      const store = await readDocumentFreshnessUncheckedStore(repo.root);
      return { left: store.changes.map((miss) => miss.baseRevision), covered: store.coveredCount };
    };
    return { ...repo, start: repo.git("rev-parse", "HEAD"), commit, stop };
  }

  it("clears those of the branch it checked, an amended commit's included", async () => {
    const turn = await missingTurn();
    await turn.commit("src/runtime.ts", "one\n");
    await turn.commit("src/other.ts", "two\n", "--amend");
    await turn.commit("src/more.ts", "three\n");
    expect(await turn.stop()).toEqual({ left: [], covered: 3 });
  });

  it("keeps that of a commit left on another branch", async () => {
    const turn = await missingTurn();
    await turn.commit("src/runtime.ts", "one\n");
    turn.git("checkout", "-q", "-b", "side");
    const fork = turn.git("rev-parse", "HEAD");
    await turn.commit("src/other.ts", "side\n");
    turn.git("checkout", "-q", "main");
    expect(await turn.stop()).toEqual({ left: [fork], covered: 1 });
  });

  it("keeps both when a commit on each branch started at one commit", async () => {
    const turn = await missingTurn();
    turn.git("checkout", "-q", "-b", "side");
    await turn.commit("src/other.ts", "side\n");
    turn.git("checkout", "-q", "main");
    await turn.commit("src/runtime.ts", "one\n");
    expect(await turn.stop()).toEqual({ left: [turn.start, turn.start], covered: 0 });
  });

  it("keeps that of another branch when the turn only edited a file after it came back", async () => {
    const turn = await missingTurn();
    turn.git("checkout", "-q", "-b", "side");
    await turn.commit("src/other.ts", "side\n");
    turn.git("checkout", "-q", "main");
    await turn.write("notes.txt", "a note\n");
    expect(await turn.stop()).toEqual({ left: [turn.start], covered: 0 });
  });

  it("clears that of a resolved merge", async () => {
    const turn = await missingTurn();
    turn.git("checkout", "-q", "-b", "side");
    await turn.write("src/runtime.ts", "side\n");
    turn.git("commit", "-q", "-am", "side");
    turn.git("checkout", "-q", "main");
    await turn.write("src/runtime.ts", "main\n");
    turn.git("commit", "-q", "-am", "main");
    expect(() => turn.git("merge", "-q", "side")).toThrow();
    await turn.commit("src/runtime.ts", "resolved\n");
    expect(await turn.stop()).toEqual({ left: [], covered: 1 });
  });
});

describe("the provider hook's misses at Stop, where no Lervo commit hook runs (pli_35088c87)", () => {
  /** A turn whose commit commands each miss the check, because the hook finds no relation web. */
  async function missingTurn() {
    const repo = await repository();
    // The side branch has its own tip, so a commit there does not start where HEAD was on main.
    repo.git("checkout", "-q", "-b", "side");
    await repo.write("notes.txt", "a note\n");
    repo.git("add", "notes.txt");
    repo.git("commit", "-q", "-m", "side note");
    repo.git("checkout", "-q", "main");
    const turn = await startTurn(repo.root);
    const web = resolve(repo.root, RELATION_WEB_STATE_PATH);
    /** Runs the hook before `git checkout <branch> && git commit`, then the command itself. */
    const commitOn = async (branch: string, path: string, content: string) => {
      await repo.write(path, content);
      const command = `git checkout ${branch} && git add ${path} && git commit -m change`;
      await rename(web, `${web}.away`);
      const notice = await freshnessContextBeforeCommit({
        workingDirectory: repo.root,
        calls: knowledgeReading("claude")!.toolCalls("Bash", { command }, repo.root),
        now: new Date(),
      }).finally(() => rename(`${web}.away`, web));
      expect(notice).toContain("(relation_web_missing)");
      repo.git("checkout", "-q", branch);
      repo.git("add", path);
      repo.git("commit", "-q", "-m", "change");
    };
    const stop = async () => {
      await freshnessBlockAtStop({
        workingDirectory: repo.root,
        providerSessionId: "session-1",
        ...turn,
        now: new Date(),
      });
      const store = await readDocumentFreshnessUncheckedStore(repo.root);
      return { left: store.changes.length, covered: store.coveredCount };
    };
    return { ...repo, commitOn, stop };
  }

  it("keeps that of a commit the command made on another branch", async () => {
    const turn = await missingTurn();
    await turn.commitOn("side", "src/other.ts", "side\n");
    turn.git("checkout", "-q", "main");
    await turn.write("src/runtime.ts", "main\n");
    turn.git("commit", "-q", "-am", "main");
    expect(await turn.stop()).toEqual({ left: 1, covered: 0 });
  });

  it("keeps both when two commands commit the same path on two branches", async () => {
    const turn = await missingTurn();
    await turn.commitOn("side", "src/other.ts", "side\n");
    turn.git("checkout", "-q", "main");
    await turn.commitOn("main", "src/other.ts", "main\n");
    expect(await turn.stop()).toEqual({ left: 2, covered: 0 });
  });
});

describe("lervo knowledge freshness confirm in an open turn (pli_1cef0c26)", () => {
  /** A turn of `session` that commits a runtime change `docs/specs/runtime.md` names. */
  async function changedTurn(session: string, contextProvider: "claude" | "codex" = "claude") {
    const repo = await repository();
    const turn = await startTurn(repo.root);
    await openSessionTurn(repo.root, session, turn, contextProvider);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "change the runtime");
    const declare = () =>
      freshnessOpenAtDeclaration({ workingDirectory: repo.root, ...turn, now: new Date() });
    expect((await declare()).documents).toEqual(["docs/specs/runtime.md"]);
    vi.stubEnv("CODEX_THREAD_ID", undefined);
    return { repo, turn, declare };
  }

  it("confirms a suspicion the calling session's turn raised before any Stop recorded it", async () => {
    const { repo, turn, declare } = await changedTurn("session-cli");
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", "session-cli");
    const run = await freshnessCommand(repo.root, ["confirm", "docs/specs/runtime.md", "--json"]);
    expect(run).toMatchObject({ code: 0, err: "" });
    expect(JSON.parse(run.out)).toMatchObject({
      documentPath: "docs/specs/runtime.md",
      status: "confirmed",
    });
    expect(await declare()).toEqual({ documents: [], unchecked: null });
    expect(
      await freshnessBlockAtStop({
        workingDirectory: repo.root,
        providerSessionId: "session-cli",
        ...turn,
        now: new Date(),
      }),
    ).toBeNull();
  });

  it("confirms nothing for a session whose own turn is not the one that changed the code", async () => {
    const { repo, declare } = await changedTurn("session-cli");
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", "session-other");
    const run = await freshnessCommand(repo.root, ["confirm", "docs/specs/runtime.md"]);
    expect(run.code).toBe(1);
    expect(run.err).toContain("docs/specs/runtime.md has no open freshness suspicion.");
    expect((await declare()).documents).toEqual(["docs/specs/runtime.md"]);
  });

  it("confirms nothing when the session's marker points at another provider's prepared context", async () => {
    const { repo, declare } = await changedTurn("session-cli", "codex");
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", "session-cli");
    const run = await freshnessCommand(repo.root, ["confirm", "docs/specs/runtime.md"]);
    expect(run.code).toBe(1);
    expect(run.err).toContain("docs/specs/runtime.md has no open freshness suspicion.");
    expect((await declare()).documents).toEqual(["docs/specs/runtime.md"]);
  });

  it("fails with the reason code first when the turn's change cannot be read", async () => {
    const { repo, turn } = await changedTurn("session-cli");
    await rm(
      resolve(
        repo.root,
        ".lervo/state/terminal-integration/prepared-snapshots",
        `${turn.observationId}.json`,
      ),
    );
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", "session-cli");
    const run = await freshnessCommand(repo.root, ["confirm", "docs/specs/runtime.md"]);
    expect(run.code).toBe(1);
    expect(run.err).toMatch(/^\[store_unavailable\] Lervo could not check this turn's change/u);
    expect(run.err).not.toContain("has no open freshness suspicion");
    // Nothing was recorded, so the turn end, else the resident, still checks the document.
    const listed = await freshnessCommand(repo.root, ["suspects", "--json"]);
    expect(JSON.parse(listed.out)).toMatchObject({ suspects: [] });
  });
});
