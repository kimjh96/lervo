import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import {
  confirmDocumentFreshnessSuspicion,
  documentFreshnessCheckoutDigest,
  listOpenDocumentFreshnessSuspicions,
  refreshRelationWeb,
  RELATION_WEB_STATE_PATH,
  sha256,
  UNLINKED_BACKLOG_PATH,
  WorkDeadlineExceededError,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  freshnessContextBeforeCommit,
  freshnessNoticeAtCommit,
} from "../src/knowledge-freshness-gate.js";
import { runKnowledgeFreshness } from "../src/knowledge-freshness-command.js";
import {
  terminalEventDraft,
  terminalProviderSessionDigest,
  unmanagedTerminalCoordinates,
} from "../src/terminal-event-coordinates.js";
import { freshnessTurnChange } from "../src/terminal-freshness-turn-change.js";
import { freshnessTurnDelta } from "../src/terminal-freshness-turn-delta.js";
import {
  freshnessBlockAtStop,
  freshnessConfirmationTurn,
  freshnessOpenAtDeclaration,
  lookForUnlinkedAtReenteredStop,
  settleFreshnessAtReenteredStop,
} from "../src/terminal-freshness-turn-end.js";
import { runTerminalDeclareCommand } from "../src/terminal-declaration-command.js";
import { knowledgeReading } from "../src/terminal-knowledge-reading.js";
import { openTerminalTurn } from "../src/terminal-open-turns.js";
import { prepareTerminalPromptContext } from "../src/terminal-prompt-context.js";
import {
  readPreparedRepositorySnapshot,
  writePreparedRepositorySnapshot,
} from "../src/terminal-prepared-snapshot.js";
import { captureTerminalRepositorySnapshot } from "../src/terminal-repository-snapshot.js";
import { runServedTerminalHook } from "../src/terminal-context-served-hook.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { createTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { answerReenteredStop } from "../src/terminal-stop-decision.js";
import { noteReachedCheckouts } from "../src/terminal-turn-reached-checkouts.js";
import {
  checkedTurnEnds,
  forgetFreshnessHandover,
  handedMisses,
  unresolvedAtSecondStops,
} from "./freshness-handover-fixture.js";

vi.mock("@lervo/repository-knowledge", async (importOriginal) => {
  const { notingFreshnessHandover } = await import("./freshness-handover-fixture.js");
  return notingFreshnessHandover(
    await importOriginal<typeof import("@lervo/repository-knowledge")>(),
  );
});

let turns = 0;
const TERMINAL_SESSION = terminalProviderSessionDigest("claude", "session-1");

/** Starts a turn as the prompt hook does: its time and the checkout's bytes then. */
async function startTurn(root: string) {
  // A second's gap keeps the reflog's whole-second times of earlier commits outside the turn.
  await new Promise((done) => setTimeout(done, 1100));
  const observationId = `tobs_freshnessturn${String((turns += 1)).padStart(3, "0")}`;
  await writePreparedRepositorySnapshot(root, {
    schemaVersion: 1,
    observationId,
    ...(await captureTerminalRepositorySnapshot(root)),
  });
  const turnStartedAt = new Date();
  await fileTimesReach(root, turnStartedAt);
  return { observationId, turnStartedAt, terminalSessionDigest: TERMINAL_SESSION };
}

/**
 * Waits until a file written now is stamped at or after `time`. Linux stamps files with the time of
 * its last clock tick, a few milliseconds back, so a write right after the start would read as one
 * before it. A provider's first write comes far later than that.
 */
async function fileTimesReach(root: string, time: Date): Promise<void> {
  const probe = `${root}-clock`;
  roots.push(probe);
  do await writeFile(probe, "");
  while ((await stat(probe)).ctimeMs < time.getTime());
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
          repositoryRevision: sha256("before the turn"),
          workstreamId: null,
          workstreamRevision: null,
          workstreamSnapshotHash: null,
          workstreamScope: null,
          workstreamDeliveredByteCount: null,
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

/** Declares, as a turn that changed the runtime in `cwd`, that its canonical sources are current. */
async function declareCurrentSources(cwd: string, observationId: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runTerminalDeclareCommand(
    ["--provider", "claude", "--observation", observationId, "--stdin"],
    {
      cwd,
      stdout: (message) => out.push(message),
      stderr: (message) => err.push(message),
      stdin: async () =>
        JSON.stringify({
          taskMode: "change",
          canonicalizationDisposition: "canonical_sources_current",
          canonicalizationOutcome: {
            schemaVersion: 1,
            kind: "no_durable_change",
            reasonCode: "implementation_only",
            summary: "The runtime changed.",
            sourcePaths: ["src/runtime.ts"],
          },
          knowledgeDisposition: "pending_background",
          deliberationDisposition: "not_requested",
          deliberationId: null,
        }),
    },
  );
  return { code, out: out.join(""), err: err.join("") };
}

/** Puts a Git first on the path that runs `action` for arguments matching a shell pattern of `cases`. */
async function breakGit(root: string, cases: readonly string[], action: string): Promise<void> {
  const bin = `${root}-bin`;
  roots.push(bin);
  await mkdir(bin);
  const git = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  await writeFile(
    resolve(bin, "git"),
    ["#!/bin/sh", `case " $* " in ${cases.join("|")}) ${action};; esac`, `exec ${git} "$@"`].join(
      "\n",
    ),
    { mode: 0o755 },
  );
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
}

/** No look for older unlinked documents fails in these scenes. */
const unreported = (line: string): never => {
  throw new Error(line);
};

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  forgetFreshnessHandover();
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

/** The second `Stop` of the session, as its hook answers it. */
async function secondStop(root: string): Promise<string> {
  const said: string[] = [];
  const input = { event: "Stop" as const, providerSessionId: "session-1", providerTurnId: null };
  const stderr = (message: string) => said.push(message);
  const io = { cwd: root, stdout: () => undefined, stderr };
  expect(
    await answerReenteredStop({ ...input, stopHookActive: true }, "claude", io, performance.now()),
  ).toBe(0);
  return said.join("");
}

const promptInput = JSON.stringify({
  hook_event_name: "UserPromptSubmit",
  session_id: "session-1",
  prompt: "Continue",
});

/** What the session's prompt hook prints. */
async function promptAnswer(root: string, stderr: string[] = []): Promise<string> {
  const out: string[] = [];
  const code = await runTerminalHookCommand(
    ["--provider", "claude", "--contract", "2"],
    {
      cwd: root,
      stdout: (message) => out.push(message),
      stderr: (message) => stderr.push(message),
      stdin: async () => promptInput,
    },
    { createTerminalStageObservation },
  );
  expect(code).toBe(0);
  return out.join("");
}

describe("ADR-1088 unlinked documents at Stop", () => {
  const start = async () => {
    const repo = await repository();
    const turn = {
      workingDirectory: repo.root,
      providerSessionId: "session-1",
      ...(await startTurn(repo.root)),
    };
    const stop = () => freshnessBlockAtStop({ ...turn, now: new Date() }, unreported);
    const stopAgainAndPrompt = async (executionRoot = repo.root) => {
      const now = new Date();
      await lookForUnlinkedAtReenteredStop({ ...turn, now });
      await settleFreshnessAtReenteredStop({ ...turn, now });
      const session = { root: repo.root, executionRoot, providerSessionId: "session-1", now };
      return (await freshnessTurnDelta(session)).unlinked;
    };
    return { repo, turn, stop, stopAgainAndPrompt };
  };
  it("reports that older documents could not be asked about, and holds no turn for it", async () => {
    const { repo, turn } = await start();
    await repo.write("docs/specs/runtime.md", "# Runtime\n\nMore.\n");
    await repo.write("docs/specs/README.md", "# Docs\n\n[Runtime](runtime.md)\n");
    await repo.write(UNLINKED_BACKLOG_PATH, "{");
    const said: string[] = [];
    const block = await freshnessBlockAtStop({ ...turn, now: new Date() }, (line) =>
      said.push(line),
    );
    expect(said).toEqual([expect.stringContaining("unlinked_backlog_not_asked: Lervo could not")]);
    expect(block ?? "").not.toContain("unlinked");
  });
  it("asks the turn to link the document it wrote, and the next turn when it did not", async () => {
    const { repo, stop, stopAgainAndPrompt } = await start();
    await repo.write("docs/specs/new.md", "# New\n");
    expect(await stop()).toContain("no other document links 1 document");
    const elsewhere = `${repo.root}-elsewhere`;
    roots.push(elsewhere);
    repo.git("worktree", "add", "-q", "--detach", elsewhere);
    expect((await stopAgainAndPrompt())?.line).toMatch(/\n {2}docs\/specs\/new\.md$/u);
    expect((await stopAgainAndPrompt(await realpath(elsewhere)))?.line).toContain(
      `\n  docs/specs/new.md (in ${await realpath(repo.root)})`,
    );
  });

  it("is quiet in the next turn once the turn linked it", async () => {
    const { repo, stop, stopAgainAndPrompt } = await start();
    await repo.write("docs/specs/new.md", "# New\n");
    expect(await stop()).toContain("\n  docs/specs/new.md");
    await repo.write("docs/specs/README.md", "# Specs\n\n[New](new.md)\n");
    expect(await stopAgainAndPrompt()).toBeNull();
  });

  it("tells the next turn of a document written after a first Stop that found no change", async () => {
    const { repo, stop, stopAgainAndPrompt } = await start();
    expect(await stop()).toBeNull();
    await repo.write("docs/specs/new.md", "# New\n");
    expect((await stopAgainAndPrompt())?.line).toContain("\n  docs/specs/new.md");
  });

  it("looks at the turn its hook ends, at the second Stop of the session", async () => {
    const { repo, turn, stop } = await start();
    await openSessionTurn(repo.root, "session-1", turn);
    expect(await stop()).toBeNull();
    await repo.write("docs/specs/new.md", "# New\n");
    await secondStop(repo.root);
    // The next prompt tells it, and the one after it, with no change in between, does not.
    expect(await promptAnswer(repo.root)).toContain("\\n  docs/specs/new.md");
    expect(await promptAnswer(repo.root)).not.toContain("docs/specs/new.md");
  });

  it("says so when it cannot record that a prompt told of them, and tells them again", async () => {
    const { repo, stop } = await start();
    await repo.write("docs/specs/new.md", "# New\n");
    await stop();
    const lock = resolve(repo.root, ".lervo/state/knowledge/freshness-suspicions/store.lock");
    await rm(lock, { force: true });
    await mkdir(lock);
    const said: string[] = [];
    expect(await promptAnswer(repo.root, said)).toContain("\\n  docs/specs/new.md");
    expect(said.join("")).toContain("prompt_mark_not_recorded (unlinked_documents, ");
    expect(await promptAnswer(repo.root)).toContain("\\n  docs/specs/new.md");
  });

  it("says so in the host's log when a served prompt cannot record it", async () => {
    const { repo, stop } = await start();
    await repo.write("docs/specs/new.md", "# New\n");
    await stop();
    const lock = resolve(repo.root, ".lervo/state/knowledge/freshness-suspicions/store.lock");
    await rm(lock, { force: true });
    await mkdir(lock);
    const late: string[] = [];
    const answer = await runServedTerminalHook(
      {
        version: 1,
        kind: "prompt",
        runtime: `sha256:${"a".repeat(64)}`,
        cwd: repo.root,
        args: ["--provider", "claude", "--contract", "2"],
        environment: { ...process.env } as never,
        elapsed: 0,
        input: promptInput,
      },
      () => true,
      (_kind, message) => late.push(message),
    );
    expect(answer.stdout).toContain("\\n  docs/specs/new.md");
    await answer.drain?.();
    expect(answer.stderr).toBe("");
    expect(late).toEqual([
      expect.stringMatching(/^prompt_mark_not_recorded \(unlinked_documents, \w+\): /u),
    ]);
  });

  it("records a second Stop whose turn cannot be read as unchecked", async () => {
    const { repo } = await start();
    const database = resolve(repo.root, ".lervo/data/events.sqlite");
    await mkdir(dirname(database), { recursive: true });
    await writeFile(database, "not a database\n");
    expect(await secondStop(repo.root)).toBe("");
    expect(handedMisses(repo.root)).toMatchObject([
      { enforcementPoint: "turn_end", reasonCode: "store_unavailable", failedStep: "turn_context" },
    ]);
  });

  it("says so when it cannot find the repository, and ends the turn", async () => {
    const directory = await mkdtemp(resolve(tmpdir(), "lervo-no-repository-"));
    roots.push(directory);
    expect(await secondStop(directory)).toContain("unlinked_look_not_recorded: Lervo could not");
  });

  it("tells the next turn that what the last one left open cannot be read", async () => {
    const { repo, stop } = await start();
    await repo.write("docs/specs/new.md", "# New\n");
    await stop();
    const sets = resolve(repo.root, ".lervo/state/knowledge/freshness-suspicions/sets.json");
    await rm(sets);
    await mkdir(sets);
    const input = { root: repo.root, executionRoot: repo.root, providerSessionId: "session-1" };
    const { lines, unlinked } = await freshnessTurnDelta({ ...input, now: new Date() });
    expect(lines).toEqual([
      expect.stringContaining("freshness_turn_delta_unread: Lervo could not"),
    ]);
    expect(unlinked).toBeNull();
  });

  it("says so when it can neither look nor record that, and ends the turn", async () => {
    const { repo } = await start();
    const database = resolve(repo.root, ".lervo/data/events.sqlite");
    await mkdir(dirname(database), { recursive: true });
    await writeFile(database, "not a database\n");
    const store = resolve(repo.root, ".lervo/state/knowledge/freshness-suspicions");
    await rm(store, { recursive: true, force: true });
    await mkdir(dirname(store), { recursive: true });
    await writeFile(store, "not a folder\n");
    expect(await secondStop(repo.root)).toMatch(/^unlinked_look_not_recorded: Lervo could not/u);
  });
});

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

  it("asks Git once for HEAD, its reflog, and the untracked files (pli_6695a197)", async () => {
    const repo = await repository();
    const turn = await startTurn(repo.root);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "change the runtime");
    await repo.write("notes.txt", "not yet committed\n");
    const prepared = await readPreparedRepositorySnapshot(repo.root, turn.observationId);
    const log = `${repo.root}-git.log`;
    roots.push(log);
    await breakGit(repo.root, ["*"], `echo "$3" >> "${log}"`);
    const change = await freshnessTurnChange(repo.root, turn.turnStartedAt, prepared!);
    const commands = (await readFile(log, "utf8")).trim().split("\n");
    const asked = (command: string) => commands.filter((name) => name === command).length;
    expect(change?.authoredPaths).toEqual(["notes.txt", "src/runtime.ts"]);
    expect([asked("rev-parse"), asked("reflog"), asked("ls-files")]).toEqual([1, 1, 1]);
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
      await freshnessBlockAtStop(
        {
          workingDirectory: repo.root,
          providerSessionId: "session-1",
          ...turn,
          now: new Date(),
        },
        unreported,
      ),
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
      await freshnessBlockAtStop(
        {
          workingDirectory: repo.root,
          providerSessionId: "session-2",
          ...turn,
          now: new Date(),
        },
        unreported,
      ),
    ).toBeNull();
  });

  it("tells the session's next turn which documents its last turn left suspect", async () => {
    const repo = await repository();
    const turn = await startTurn(repo.root);
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "change the runtime");
    const stop = { workingDirectory: repo.root, providerSessionId: "session-1", now: new Date() };
    expect(await freshnessBlockAtStop({ ...stop, ...turn }, unreported)).toContain(
      "docs/specs/runtime.md",
    );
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

describe("a turn that moves to another worktree (pli_c414a75e)", () => {
  /** A turn begun in the main checkout that makes a worktree and goes on there. */
  async function movedTurn(existing = false) {
    const repo = await repository();
    // The main checkout keeps its event store, so a linked worktree records there.
    await (await openProjectStorage(repo.root)).close();
    const moved = `${await realpath(repo.root)}-moved`;
    roots.push(moved);
    const add = () => repo.git("worktree", "add", "-q", "-b", "side", moved);
    if (existing) {
      add();
      await writeFile(resolve(moved, "src/runtime.ts"), "export const alive = 1;\n");
    }
    const turn = await startTurn(repo.root);
    if (!existing) add();
    const stop = { workingDirectory: moved, providerSessionId: "session-1", now: new Date() };
    return {
      ...repo,
      root: await realpath(repo.root),
      moved,
      turn,
      stop,
      block: () => freshnessBlockAtStop({ ...stop, ...turn }, unreported),
      declare: () =>
        freshnessOpenAtDeclaration({ workingDirectory: moved, ...turn, now: new Date() }),
      writeMoved: (path: string, content: string) => writeFile(resolve(moved, path), content),
      commitMoved: () =>
        execFileSync("git", ["-C", moved, "commit", "-q", "-am", "change the runtime"]),
      misses: () => handedMisses(repo.root),
      checked: () => checkedTurnEnds(repo.root),
      /** The turn end that checked `root`. */
      checkedAt: (root: string) =>
        checkedTurnEnds(repo.root).find(
          (check) => check.checkoutDigest === documentFreshnessCheckoutDigest(root),
        ),
      open: () => listOpenDocumentFreshnessSuspicions(repo.root),
    };
  }

  it("checks what the turn committed in the worktree it made", async () => {
    const at = await movedTurn();
    await at.writeMoved("src/runtime.ts", "export const alive = false;\n");
    at.commitMoved();
    const block = await at.block();
    expect(block).toContain("docs/specs/runtime.md");
    expect(block).not.toContain("where this turn began");
    expect(at.misses()).toEqual([]);
    const [checked] = at.checked();
    expect(checked?.change.createdCommits).toEqual([at.git("rev-parse", "side")]);
    expect(checked?.change.baseRevision).toBe(at.git("rev-parse", "main"));
  });

  it("checks both checkouts, names the one the turn left, and settles each in its own", async () => {
    const at = await movedTurn();
    await at.write("src/runtime.ts", "export const alive = false;\n");
    await at.writeMoved("src/runtime.ts", "export const alive = 0;\n");
    expect((await at.declare()).documents).toEqual([
      `docs/specs/runtime.md --root ${at.root}`,
      "docs/specs/runtime.md",
    ]);
    const block = await at.block();
    expect(block).toContain(`In ${at.root}, where this turn began`);
    expect(block?.split("docs/specs/runtime.md:")).toHaveLength(3);
    // Only the checkout the turn left gets its document updated.
    await at.write("docs/specs/runtime.md", "# Runtime\n\nSee `src/runtime.ts`, now false.\n");
    await settleFreshnessAtReenteredStop(at.stop);
    // One of the two is left, and it is the one of the checkout the turn ended in.
    expect(at.checked()).toHaveLength(2);
    expect(unresolvedAtSecondStops()).toEqual([1]);
    expect(await at.open()).toMatchObject([
      {
        suspicionSetId: at.checkedAt(at.moved)!.result.suspicionSetId,
        document: { settlement: { settlement: "unresolved" } },
      },
    ]);
    const delta = async (executionRoot: string) =>
      (
        await freshnessTurnDelta({
          root: at.root,
          executionRoot,
          providerSessionId: "session-1",
          now: new Date(),
        })
      ).lines;
    expect((await delta(at.moved))[0]).toMatch(/confirm docs\/specs\/runtime\.md\.$/u);
    expect((await delta(at.root))[0]).toContain(
      `confirm docs/specs/runtime.md --root ${at.moved}.`,
    );
  });

  it("settles the suspicion of the checkout confirm is run for", async () => {
    const at = await movedTurn();
    await at.write("src/runtime.ts", "export const alive = false;\n");
    await at.writeMoved("src/runtime.ts", "export const alive = 0;\n");
    await at.block();
    for (const [root, open] of [
      [at.moved, 1],
      [at.root, 0],
    ] as const) {
      const confirmed = await confirmDocumentFreshnessSuspicion({
        root,
        stateRoot: at.root,
        documentPath: "docs/specs/runtime.md",
        sessionDigest: "sha256:session-1",
        now: new Date(),
      });
      expect(confirmed).toMatchObject({
        status: "confirmed",
        suspicionSetId: at.checkedAt(root)!.result.suspicionSetId,
      });
      expect(await at.open()).toHaveLength(open);
    }
  });

  it("does not count what a worktree already held uncommitted before the turn", async () => {
    const at = await movedTurn(true);
    expect(await at.block()).toBeNull();
    expect(at.misses()).toEqual([]);
    expect(at.checked()).toEqual([]);
    expect(await at.open()).toEqual([]);
    // Writing the same file again in the turn makes it the turn's.
    await at.writeMoved("src/runtime.ts", "export const alive = 2;\n");
    expect(await at.block()).toContain("docs/specs/runtime.md");
  });

  it("counts a file the turn removed in the worktree it moved to", async () => {
    const at = await movedTurn(true);
    await rm(resolve(at.moved, "src/runtime.ts"));
    expect(await at.block()).toContain("which this turn removes");
  });

  it("checks a checkout the turn worked in and left, and confirms its document there", async () => {
    const at = await movedTurn(true);
    const call = (now: Date) =>
      noteReachedCheckouts({
        provider: "claude",
        providerSessionId: "session-1",
        workingDirectory: at.root,
        calls: [{ kind: "write", paths: [resolve(at.moved, "src/runtime.ts")] }],
        now,
      });
    await call(at.turn.turnStartedAt);
    await at.writeMoved("src/runtime.ts", "export const alive = false;\n");
    const back = { ...at.stop, workingDirectory: at.root };
    const declared = await freshnessOpenAtDeclaration({ ...back, ...at.turn });
    expect(declared).toEqual({
      documents: [`docs/specs/runtime.md --root ${at.moved}`],
      unchecked: null,
    });
    const block = await freshnessBlockAtStop({ ...back, ...at.turn }, unreported);
    expect(block).toContain(`In ${at.moved}, where this turn also worked`);
    expect(block).toContain("docs/specs/runtime.md");
    expect(at.checked().map((check) => check.checkoutDigest)).toEqual([
      documentFreshnessCheckoutDigest(at.moved),
    ]);
    expect(await at.open()).toHaveLength(1);
    await confirmDocumentFreshnessSuspicion({
      root: at.moved,
      stateRoot: at.root,
      documentPath: "docs/specs/runtime.md",
      sessionDigest: "sha256:session-1",
      now: new Date(),
    });
    expect(await at.open()).toEqual([]);
  });

  it("records a change in a checkout it reached that no editing tool of the turn named", async () => {
    const at = await movedTurn(true);
    await noteReachedCheckouts({
      provider: "claude",
      providerSessionId: "session-1",
      workingDirectory: at.root,
      calls: [{ kind: "write", paths: [at.moved], possible: true }],
      now: at.turn.turnStartedAt,
    });
    await at.writeMoved("src/runtime.ts", "export const alive = false;\n");
    const back = { ...at.stop, workingDirectory: at.root };
    expect(await freshnessBlockAtStop({ ...back, ...at.turn }, unreported)).toBeNull();
    expect(at.misses()).toMatchObject([
      {
        reasonCode: "turn_authorship_unknown",
        failedStep: "turn_change",
        checkoutDigest: documentFreshnessCheckoutDigest(at.moved),
      },
    ]);
  });

  it("confirms the document of the checkout it is run for", async () => {
    const at = await movedTurn();
    await at.write("src/runtime.ts", "export const alive = false;\n");
    const changeOf = (workingDirectory: string) =>
      freshnessConfirmationTurn({ workingDirectory, ...at.turn });
    expect(await changeOf(at.moved)).toBeNull();
    expect(await changeOf(at.root)).toMatchObject({
      change: { authoredPaths: ["src/runtime.ts"] },
      checkoutDigest: documentFreshnessCheckoutDigest(at.root),
    });
  });

  it("records the checkout whose start its reflog does not tell, and still checks the other", async () => {
    const at = await movedTurn();
    await at.write("src/runtime.ts", "export const alive = false;\n");
    await at.writeMoved("src/runtime.ts", "export const alive = 0;\n");
    execFileSync("git", ["-C", at.moved, "reflog", "expire", "--expire=now", "--all"]);
    expect(await at.block()).toContain(`In ${at.root}`);
    expect(at.misses()).toMatchObject([
      { reasonCode: "store_unavailable", failedStep: "turn_change" },
    ]);
  });

  /** A moved turn that changed the runtime in both checkouts, and a Git that breaks in `broken`. */
  async function turnWithBrokenGit(how: "fails" | "hangs", broken: ("left" | "ended")[]) {
    const at = await movedTurn();
    await at.write("src/runtime.ts", "export const alive = false;\n");
    await at.writeMoved("src/runtime.ts", "export const alive = 0;\n");
    const cases = broken.map(
      (which) => `*" ${which === "left" ? at.root : at.moved} "*"ls-files "*"--others "*`,
    );
    await breakGit(at.root, cases, how === "hangs" ? "exec sleep 60" : "exit 128");
    return { ...at, digestOf: { left: at.root, ended: at.moved } };
  }

  it.each([
    ["left", "fails", "turn_change_unavailable"],
    ["left", "hangs", "deadline_exceeded"],
    ["ended", "fails", "turn_change_unavailable"],
    ["ended", "hangs", "deadline_exceeded"],
  ] as const)(
    "keeps the other checkout's result when Git in the one it %s %s",
    async (broken, how, reasonCode) => {
      const at = await turnWithBrokenGit(how, [broken]);
      const block = await at.block();
      expect(block).toContain("docs/specs/runtime.md");
      expect(block?.includes(`In ${at.root}, where this turn began`)).toBe(broken === "ended");
      expect(at.misses()).toMatchObject([
        {
          reasonCode,
          failedStep: "turn_change",
          checkoutDigest: documentFreshnessCheckoutDigest(at.digestOf[broken]),
        },
      ]);
      const checked = at.digestOf[broken === "left" ? "ended" : "left"];
      expect(at.checked().map((check) => check.checkoutDigest)).toEqual([
        documentFreshnessCheckoutDigest(checked),
      ]);
      vi.unstubAllEnvs();
      await settleFreshnessAtReenteredStop(at.stop);
      const { lines } = await freshnessTurnDelta({
        root: at.root,
        executionRoot: at.moved,
        providerSessionId: "session-1",
        now: new Date(),
      });
      expect(lines[0]).toContain("docs/specs/runtime.md is still suspect");
    },
  );

  it("tells a declaration which checkout Git could not read, and names the other's documents", async () => {
    const left = await turnWithBrokenGit("fails", ["left"]);
    const atLeft = await left.declare();
    expect(atLeft.documents).toEqual(["docs/specs/runtime.md"]);
    expect(atLeft.unchecked).toContain(`In ${left.root}: `);
    expect(atLeft.unchecked).toContain("(turn_change_unavailable)");
    vi.unstubAllEnvs();
    const both = await turnWithBrokenGit("fails", ["left", "ended"]);
    const atBoth = await both.declare();
    expect(atBoth.documents).toEqual([]);
    expect(atBoth.unchecked?.split("\n")).toHaveLength(2);
    expect(both.misses()).toEqual([]);
  });

  it("names the checkout Git could not read in the refusal of a declaration", async () => {
    const at = await turnWithBrokenGit("fails", ["left"]);
    await openSessionTurn(at.root, "session-1", at.turn);
    const run = await declareCurrentSources(at.moved, at.turn.observationId);
    expect(run.code).toBe(1);
    expect(run.err).toContain("canonical_sources_current is refused");
    expect(run.err).toContain("(docs/specs/runtime.md)");
    expect(run.err).toContain(`In ${at.root}: `);
    expect(run.err).toContain("(turn_change_unavailable)");
  });

  it("records a turn whose checkouts Git could not list as Git's failure", async () => {
    const at = await movedTurn();
    await at.writeMoved("src/runtime.ts", "export const alive = 0;\n");
    await breakGit(at.root, ['*" worktree list "*'], "exit 128");
    expect(await at.block()).toBeNull();
    expect(at.misses()).toMatchObject([
      { reasonCode: "turn_change_unavailable", failedStep: "prepared_snapshot" },
    ]);
  });

  it("records one miss for each checkout Git could not read", async () => {
    const at = await turnWithBrokenGit("fails", ["left", "ended"]);
    expect(await at.block()).toBeNull();
    expect(
      at
        .misses()
        .map((miss) => miss.checkoutDigest)
        .sort(),
    ).toEqual([at.root, at.moved].map(documentFreshnessCheckoutDigest).sort());
  });

  it("neither settles nor names the document of a checkout that is gone by another's", async () => {
    const at = await movedTurn();
    await at.writeMoved("src/runtime.ts", "export const alive = 0;\n");
    expect(await at.block()).toContain("docs/specs/runtime.md");
    at.git("worktree", "remove", "--force", at.moved);
    const lines = async () =>
      (
        await freshnessTurnDelta({
          root: at.root,
          executionRoot: at.root,
          providerSessionId: "session-1",
          now: new Date(),
        })
      ).lines;
    // The main checkout's document still holds the bytes the turn left, so only its place tells.
    await settleFreshnessAtReenteredStop({ ...at.stop, workingDirectory: at.root });
    expect(await lines()).toEqual([]);
    // Nor does an update of the main checkout's document settle the one that is gone.
    await at.write("docs/specs/runtime.md", "# Runtime\n\nSee `src/runtime.ts`, now 0.\n");
    await settleFreshnessAtReenteredStop({ ...at.stop, workingDirectory: at.root });
    expect(await at.open()).toMatchObject([
      { document: { settlement: { settlement: "unresolved" } } },
    ]);
  });

  it("records a turn whose snapshot no checkout holds", async () => {
    const at = await movedTurn();
    await at.writeMoved("src/runtime.ts", "export const alive = 0;\n");
    expect(
      await freshnessBlockAtStop(
        { ...at.stop, ...at.turn, observationId: "tobs_nowhere0001" },
        unreported,
      ),
    ).toBeNull();
    expect(at.misses()).toMatchObject([
      { reasonCode: "store_unavailable", failedStep: "prepared_snapshot" },
    ]);
  });
});

/**
 * What a turn end needs to tell the misses it made up for from those it did not: where each missed
 * commit started, and which of the turn's commits it checked and where those started. Clearing them
 * is the knowledge package's, whose tests take these same shapes.
 */
function handedAtStop(root: string) {
  const checks = checkedTurnEnds(root);
  expect(checks).toHaveLength(1);
  const { createdCommits, commitStarts } = checks[0]!.change;
  return {
    missedFrom: handedMisses(root).map((miss) => miss.baseRevision),
    checked: createdCommits,
    // Newest first, as HEAD's reflog holds them.
    starts: commitStarts.map(({ from, commit }) => [from, commit]),
  };
}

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
      await freshnessBlockAtStop(
        {
          workingDirectory: repo.root,
          providerSessionId: "session-1",
          ...turn,
          now: new Date(),
        },
        unreported,
      );
      return handedAtStop(repo.root);
    };
    return { ...repo, start: repo.git("rev-parse", "HEAD"), commit, stop };
  }

  it("clears those of the branch it checked, an amended commit's included", async () => {
    const turn = await missingTurn();
    const first = await turn.commit("src/runtime.ts", "one\n");
    const amended = await turn.commit("src/other.ts", "two\n", "--amend");
    const last = await turn.commit("src/more.ts", "three\n");
    // The amended commit is held by the one that replaced it, so its start leads there.
    expect(await turn.stop()).toEqual({
      missedFrom: [turn.start, first, amended],
      checked: [amended, last],
      starts: [
        [amended, last],
        [first, amended],
        [turn.start, amended],
      ],
    });
  });

  it("keeps that of a commit left on another branch", async () => {
    const turn = await missingTurn();
    const fork = await turn.commit("src/runtime.ts", "one\n");
    turn.git("checkout", "-q", "-b", "side");
    const side = await turn.commit("src/other.ts", "side\n");
    turn.git("checkout", "-q", "main");
    expect(await turn.stop()).toEqual({
      missedFrom: [turn.start, fork],
      checked: [fork],
      starts: [
        [fork, side],
        [turn.start, fork],
      ],
    });
  });

  it("keeps both when a commit on each branch started at one commit", async () => {
    const turn = await missingTurn();
    turn.git("checkout", "-q", "-b", "side");
    const side = await turn.commit("src/other.ts", "side\n");
    turn.git("checkout", "-q", "main");
    const main = await turn.commit("src/runtime.ts", "one\n");
    expect(await turn.stop()).toEqual({
      missedFrom: [turn.start, turn.start],
      checked: [main],
      starts: [
        [turn.start, main],
        [turn.start, side],
      ],
    });
  });

  it("keeps that of another branch when the turn only edited a file after it came back", async () => {
    const turn = await missingTurn();
    turn.git("checkout", "-q", "-b", "side");
    const side = await turn.commit("src/other.ts", "side\n");
    turn.git("checkout", "-q", "main");
    await turn.write("notes.txt", "a note\n");
    expect(await turn.stop()).toEqual({
      missedFrom: [turn.start],
      checked: [],
      starts: [[turn.start, side]],
    });
  });

  it("clears that of a resolved merge", async () => {
    const turn = await missingTurn();
    turn.git("checkout", "-q", "-b", "side");
    await turn.write("src/runtime.ts", "side\n");
    turn.git("commit", "-q", "-am", "side");
    const side = turn.git("rev-parse", "HEAD");
    turn.git("checkout", "-q", "main");
    await turn.write("src/runtime.ts", "main\n");
    turn.git("commit", "-q", "-am", "main");
    const main = turn.git("rev-parse", "HEAD");
    expect(() => turn.git("merge", "-q", "side")).toThrow();
    const merge = await turn.commit("src/runtime.ts", "resolved\n");
    const { checked, ...handed } = await turn.stop();
    expect([...checked].sort()).toEqual([main, side, merge].sort());
    expect(handed).toEqual({
      missedFrom: [main],
      starts: [
        [main, merge],
        [turn.start, main],
        [turn.start, side],
      ],
    });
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
      await freshnessBlockAtStop(
        {
          workingDirectory: repo.root,
          providerSessionId: "session-1",
          ...turn,
          now: new Date(),
        },
        unreported,
      );
      // A miss that names no start is kept, whatever the turn end checked.
      return handedAtStop(repo.root).missedFrom;
    };
    return { ...repo, commitOn, stop };
  }

  it("keeps that of a commit the command made on another branch", async () => {
    const turn = await missingTurn();
    await turn.commitOn("side", "src/other.ts", "side\n");
    turn.git("checkout", "-q", "main");
    await turn.write("src/runtime.ts", "main\n");
    turn.git("commit", "-q", "-am", "main");
    expect(await turn.stop()).toEqual([undefined]);
  });

  it("keeps both when two commands commit the same path on two branches", async () => {
    const turn = await missingTurn();
    await turn.commitOn("side", "src/other.ts", "side\n");
    turn.git("checkout", "-q", "main");
    await turn.commitOn("main", "src/other.ts", "main\n");
    expect(await turn.stop()).toEqual([undefined, undefined]);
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
      await freshnessBlockAtStop(
        {
          workingDirectory: repo.root,
          providerSessionId: "session-cli",
          ...turn,
          now: new Date(),
        },
        unreported,
      ),
    ).toBeNull();
  });

  it("confirms the calling turn's own suspicion while the recorded ones cannot be read", async () => {
    const { repo, declare } = await changedTurn("session-cli");
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", "session-cli");
    const sets = resolve(repo.root, ".lervo/state/knowledge/freshness-suspicions/sets.json");
    await mkdir(dirname(sets), { recursive: true });
    await writeFile(sets, '{"schemaVersion":');
    const run = await freshnessCommand(repo.root, ["confirm", "docs/specs/runtime.md", "--json"]);
    expect(run).toMatchObject({ code: 0, err: "" });
    expect(JSON.parse(run.out)).toMatchObject({ status: "confirmed" });
    expect(await declare()).toEqual({ documents: [], unchecked: null });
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

  it("says a declaration's documents were not checked when the turn's change cannot be read", async () => {
    const { repo, turn } = await changedTurn("session-cli");
    await rm(
      resolve(
        repo.root,
        ".lervo/state/terminal-integration/prepared-snapshots",
        `${turn.observationId}.json`,
      ),
    );
    const run = await declareCurrentSources(repo.root, turn.observationId);
    expect(run.err).toContain("(store_unavailable)");
    expect(run).toMatchObject({
      code: 0,
      out: expect.stringContaining("Terminal turn disposition declared."),
    });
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
    expect(run.err).toMatch(/^store_unavailable: Lervo could not check this turn's change/u);
    expect(run.err).not.toContain("has no open freshness suspicion");
    // Nothing was recorded, so the turn end, else the resident, still checks the document.
    const listed = await freshnessCommand(repo.root, ["suspects", "--json"]);
    expect(JSON.parse(listed.out)).toMatchObject({ suspects: [] });
  });
});
