import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { openProjectStorage } from "@lervo/project-storage";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenTerminalTurn } from "../src/terminal-open-turns.js";
import { openTurnJudgmentOffset } from "../src/terminal-turn-start.js";
import {
  listTerminalTurnSettlements,
  rewriteTerminalTurnSettlement,
  settledTerminalTurnEventId,
  type TerminalTurnSettlementRequest,
  writeTerminalTurnSettlement,
} from "../src/terminal-turn-settlement.js";
import {
  acquireTerminalTurnSettlementLease,
  readTerminalTurnSettlementDrops,
} from "../src/terminal-turn-settlement-lease.js";
import { settleTerminalTurns } from "../src/terminal-turn-settlement-worker.js";
import {
  TERMINAL_TURN_SETTLEMENT_FAILURES,
  terminalTurnSettlementFailures,
} from "../src/terminal-turn-settlement-failures.js";
import { withPrivateFileLock } from "../src/private-file-lock.js";
import { readTurnGovernance } from "../src/turn-governance-record.js";
import { inspectOperatingAttention } from "../src/operating-attention-inspection.js";
import {
  terminalCachedBaseDirectory,
  terminalCachedBaseNameDigest,
} from "../src/terminal-cached-base-turn.js";
import {
  removeTerminalHookRepositories,
  terminalEvents as events,
  terminalHook as hook,
  terminalHookRepository as repository,
} from "./terminal-hook-repository-fixture.js";
import { carriedLines, ownLine } from "./carried-transcript-fixture.js";
import { storeGoverningIndex } from "./governing-index-fixture.js";

/** Where Stop and the settlement worker queue a turn for its skill assessment. */
const skillQueue = ".lervo/state/knowledge/terminal-skills/queue";

afterEach(removeTerminalHookRepositories);

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

/** A settlement request for `contextEventId`, as a hook writes one. */
const request = (contextEventId: string, executionRoot: string): TerminalTurnSettlementRequest => ({
  schemaVersion: 1,
  provider: "claude",
  providerSessionDigest: `sha256:${"a".repeat(64)}`,
  contextEventId,
  ending: "next_prompt",
  executionRoot,
  afterObservationId: null,
  transcriptStart: null,
  transcriptEnd: null,
  requestedAt: new Date().toISOString(),
  attempts: 0,
});

/** The kept failures, failing the test when the record does not read. */
const keptFailures = async (root: string) => {
  const reading = await terminalTurnSettlementFailures.read(root);
  if (reading.status !== "read")
    throw new Error(`The failure record does not read: ${reading.reason}`);
  return reading.failures;
};

/** Sets the store's files aside so the store cannot open, and puts them back. */
async function setStoreAside(root: string) {
  const database = resolve(root, ".lervo/data/events.sqlite");
  // The WAL holds the newest events until a checkpoint, so it is kept with the database (Bora).
  const files = ["", "-wal", "-shm"].map((suffix) => `${database}${suffix}`);
  // The hook this process ran can still hold the store after its answer. When it closes the store,
  // SQLite writes the WAL into the database and removes both side files, so one may go at any time.
  const moved: string[] = [];
  for (const file of files) {
    const kept = await rename(file, `${file}.kept`).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT" || file === database) throw error;
        return false;
      },
    );
    if (kept) moved.push(file);
  }
  await writeFile(database, "not a database, so the store cannot be opened\n".repeat(200));
  return async () => {
    for (const file of files) await rm(file, { force: true });
    for (const file of moved) await rename(`${file}.kept`, file);
  };
}

const prompt = (cwd: string, turn: string, text = "Raise the password limit.") =>
  hook(cwd, {
    hook_event_name: "UserPromptSubmit",
    session_id: "settle-session",
    turn_id: turn,
    prompt: text,
  });

describe("the owner rules a prompt's context counts", () => {
  it("records the counts in a schema-15 envelope, and nothing below it", async () => {
    const root = await repository(15);
    await prompt(root, "turn-1");
    const [counted] = await events(root, ["terminal.context.prepared"]);
    expect(counted).toMatchObject({
      schemaVersion: 15,
      payload: {
        appliedInstructions: {
          status: expect.stringMatching(/^(complete|incomplete|unavailable)$/u),
          preparedCount: expect.any(Number),
        },
      },
    });
    const older = await repository(14);
    await prompt(older, "turn-1");
    const [uncounted] = await events(older, ["terminal.context.prepared"]);
    expect(uncounted?.schemaVersion).toBe(1);
    expect(uncounted?.payload).not.toHaveProperty("appliedInstructions");
  }, 60_000);

  it("writes a schema-27 envelope that names a stop only when its line was carried (ADR-0852)", async () => {
    const root = await repository(27);
    await prompt(root, "turn-1");
    const [prepared] = await events(root, ["terminal.context.prepared"]);
    expect(prepared?.schemaVersion).toBe(27);
    // This repository has no convergence stop, so no line was carried.
    expect(prepared?.payload).not.toHaveProperty("convergenceStopShown");
    const older = await repository(26);
    await prompt(older, "turn-1");
    const [before] = await events(older, ["terminal.context.prepared"]);
    expect(before?.schemaVersion).toBe(15);
    expect(before?.payload).not.toHaveProperty("convergenceStopShown");
  }, 60_000);
});

describe("turns that end without a Stop hook", () => {
  it("settles an interrupted turn at the next prompt, once, with its change and assessment", async () => {
    const root = await repository(12);
    await prompt(root, "turn-1");
    const [first] = await events(root, ["terminal.context.prepared"]);
    // The turn changes a file, and the owner interrupts it: no Stop hook runs.
    await writeFile(resolve(root, "login.ts"), "export const maximum = 1024;\n");
    await prompt(root, "turn-2", "Go on.");

    const [request] = await listTerminalTurnSettlements(root);
    expect(request).toMatchObject({
      contextEventId: first?.eventId,
      ending: "next_prompt",
      executionRoot: root,
      attempts: 0,
    });
    // Repository state names the session only by its digest.
    const directory = resolve(root, ".lervo/state/terminal-integration/turn-settlements");
    for (const name of await readdir(directory))
      expect(await readFile(resolve(directory, name), "utf8")).not.toContain("settle-session");
    expect(await settleTerminalTurns(root)).toBe(1);
    const [settled] = await events(root, ["terminal.turn.observed"]);
    expect(settled?.eventId).toBe(settledTerminalTurnEventId(first!.eventId));
    expect(settled?.schemaVersion).toBe(12);
    expect(settled?.payload).toMatchObject({
      contextEventId: first?.eventId,
      ending: "next_prompt",
      completionResult: "not_checked",
      repositoryChanged: true,
      referenceTelemetry: "unavailable",
    });
    expect(["current", "action_required"]).toContain(
      (settled?.payload as { lifecycleStatus: string }).lifecycleStatus,
    );
    const [change] = await events(root, ["repository.change.completed"]);
    expect(change?.payload).toMatchObject({ sourceEventId: settled?.eventId });
    expect(await exists(resolve(root, skillQueue, `${first!.eventId}.json`))).toBe(true);
    expect(await listTerminalTurnSettlements(root)).toEqual([]);

    // A second worker, or the same request written again, records nothing more.
    expect(await writeTerminalTurnSettlement(root, request!)).toBe(true);
    expect(await settleTerminalTurns(root)).toBe(0);
    expect(await events(root, ["terminal.turn.observed"])).toHaveLength(1);
    expect(await listTerminalTurnSettlements(root)).toEqual([]);
  }, 60_000);

  it("keeps the replaced turn's start for its judgment and settles from the marker's own", async () => {
    const root = await repository(12);
    const claude = resolve(dirname(root), "claude");
    vi.stubEnv("CLAUDE_CONFIG_DIR", claude);
    const transcript = resolve(claude, "projects/p/session.jsonl");
    await mkdir(dirname(transcript), { recursive: true });
    await writeFile(transcript, '{"type":"user"}\n');
    const session = { session_id: "queued-session", transcript_path: transcript };
    await hook(root, { hook_event_name: "UserPromptSubmit", ...session, prompt: "Raise it." });
    const directory = resolve(root, ".lervo/state/terminal-integration/open-turns");
    const marker = async () => {
      const [name] = await readdir(directory);
      return JSON.parse(await readFile(resolve(directory, name!), "utf8")) as {
        transcript: { offset: number };
        judgeFrom?: { offset: number };
      };
    };
    const first = await marker();
    expect(first).not.toHaveProperty("judgeFrom");
    // The turn writes, and a prompt queued inside it opens the next marker before any Stop.
    await writeFile(transcript, '{"type":"user"}\n{"type":"assistant"}\n');
    await hook(root, { hook_event_name: "UserPromptSubmit", ...session, prompt: "Also this." });
    const second = await marker();
    expect(second.judgeFrom).toEqual(first.transcript);
    expect(second.transcript.offset).toBeGreaterThan(first.transcript.offset);
    const [request] = await listTerminalTurnSettlements(root);
    expect(request?.transcriptStart).toEqual(first.transcript);
    // A third prompt keeps the first start.
    await writeFile(transcript, '{"type":"user"}\n{"type":"assistant"}\n{"type":"user"}\n');
    await hook(root, { hook_event_name: "UserPromptSubmit", ...session, prompt: "And this." });
    expect((await marker()).judgeFrom).toEqual(first.transcript);
  }, 60_000);

  it("judges a first turn from offset 0 when a prompt queued inside it replaces its marker", async () => {
    const root = await repository(12);
    const claude = resolve(dirname(root), "claude");
    vi.stubEnv("CLAUDE_CONFIG_DIR", claude);
    const transcript = resolve(claude, "projects/p/session.jsonl");
    await mkdir(dirname(transcript), { recursive: true });
    const session = { session_id: "first-queued-session", transcript_path: transcript };
    // The session's first prompt: the provider has not created the transcript yet.
    await hook(root, { hook_event_name: "UserPromptSubmit", ...session, prompt: "Raise it." });
    const directory = resolve(root, ".lervo/state/terminal-integration/open-turns");
    const marker = async () => {
      const [name] = await readdir(directory);
      return JSON.parse(await readFile(resolve(directory, name!), "utf8")) as OpenTerminalTurn;
    };
    expect(await marker()).toMatchObject({ transcript: null, transcriptAbsent: transcript });
    // The first turn writes 5000 bytes, and a prompt queued inside it opens the next marker.
    await writeFile(transcript, `${'{"type":"user"}\n'.repeat(312)}${"x".repeat(7)}\n`);
    await hook(root, { hook_event_name: "UserPromptSubmit", ...session, prompt: "Also this." });
    const second = await marker();
    expect(second.transcript?.offset).toBe(5000);
    expect(second.judgeFrom).toMatchObject({ path: transcript, offset: 0, prefixBytes: 0 });
    expect(openTurnJudgmentOffset(second, transcript, null)).toBe(0);
  }, 60_000);

  it("judges such a first turn from its own words when its transcript began as a copy (ADR-1168)", async () => {
    const root = await repository(12);
    const claude = resolve(dirname(root), "claude");
    vi.stubEnv("CLAUDE_CONFIG_DIR", claude);
    const transcript = resolve(claude, "projects/p/session.jsonl");
    await mkdir(dirname(transcript), { recursive: true });
    const session = { session_id: "carried-session", transcript_path: transcript };
    await hook(root, { hook_event_name: "UserPromptSubmit", ...session, prompt: "Raise it." });
    const copied = carriedLines(['{"type":"user"}']);
    await writeFile(transcript, copied + ownLine('{"type":"user"}'));
    await hook(root, { hook_event_name: "UserPromptSubmit", ...session, prompt: "Also this." });
    const directory = resolve(root, ".lervo/state/terminal-integration/open-turns");
    const [name] = await readdir(directory);
    const second = JSON.parse(
      await readFile(resolve(directory, name!), "utf8"),
    ) as OpenTerminalTurn;
    expect(second.judgeFrom?.offset).toBe(Buffer.byteLength(copied));
  }, 60_000);

  it("leaves an interrupted turn open past a cached-base prompt for the next prepared one", async () => {
    const root = await repository(12);
    // The launcher keeps its store under the home directory; keep this test's apart.
    vi.stubEnv("HOME", dirname(root));
    const session = { session_id: "cached-session" };
    await hook(root, { hook_event_name: "UserPromptSubmit", ...session, prompt: "Raise it." });
    const [first] = await events(root, ["terminal.context.prepared"]);
    // The owner interrupts turn 1; the launcher answers turn 2 from the cached base, which
    // prepares nothing and leaves the session's turn file.
    await writeFile(resolve(root, "login.ts"), "export const maximum = 1024;\n");
    const directory = terminalCachedBaseDirectory();
    await mkdir(directory, { recursive: true });
    const turnFile = resolve(directory, `${terminalCachedBaseNameDigest("cached-session")}.turn`);
    await writeFile(turnFile, "");
    const later = new Date(Date.parse(first!.occurredAt) + 1000);
    await utimes(turnFile, later, later);
    await hook(root, { hook_event_name: "Stop", ...session, last_assistant_message: "Done." });

    // Stop 2 records nothing, and turn 1 stays open for the next prepared prompt to settle.
    expect(await events(root, ["terminal.turn.observed"])).toEqual([]);
    expect(await listTerminalTurnSettlements(root)).toEqual([]);
    await hook(root, { hook_event_name: "UserPromptSubmit", ...session, prompt: "Go on." });
    const [request] = await listTerminalTurnSettlements(root);
    expect(request).toMatchObject({ contextEventId: first?.eventId, ending: "next_prompt" });
    expect(request?.afterObservationId).toMatch(/^tobs_[a-f0-9]{32}$/u);
    expect(await settleTerminalTurns(root)).toBe(1);
    const [settled] = await events(root, ["terminal.turn.observed"]);
    expect(settled?.payload).toMatchObject({
      contextEventId: first?.eventId,
      ending: "next_prompt",
      repositoryChanged: true,
    });
  }, 60_000);

  it("leaves a turn that Stop observed, and records nothing below schema 12", async () => {
    const root = await repository(12);
    await prompt(root, "turn-1");
    await hook(root, {
      hook_event_name: "Stop",
      session_id: "settle-session",
      turn_id: "turn-1",
      last_assistant_message: "Done.",
    });
    await prompt(root, "turn-2", "Go on.");
    expect(await listTerminalTurnSettlements(root)).toEqual([]);

    const older = await repository(11);
    await prompt(older, "turn-1");
    await prompt(older, "turn-2", "Go on.");
    await hook(older, {
      hook_event_name: "SessionStart",
      session_id: "settle-session",
      source: "resume",
    });
    expect(await listTerminalTurnSettlements(older)).toEqual([]);

    // A request a writer cannot record, as after an activation rollback, is dropped and counted.
    const [context] = await events(older, ["terminal.context.prepared"]);
    expect(await writeTerminalTurnSettlement(older, request(context!.eventId, older))).toBe(true);
    expect(await settleTerminalTurns(older)).toBe(0);
    expect(await listTerminalTurnSettlements(older)).toEqual([]);
    expect(await readTerminalTurnSettlementDrops(older)).toMatchObject({
      writer_below_schema_12: 1,
    });
  }, 60_000);

  it("runs one worker at a time and drops a request that keeps failing", async () => {
    const root = await repository(12);
    await prompt(root, "turn-1");
    const [context] = await events(root, ["terminal.context.prepared"]);
    // A checkout that is gone fails every attempt.
    const failing = request(context!.eventId, resolve(root, "gone"));
    expect(await writeTerminalTurnSettlement(root, failing)).toBe(true);

    // While another worker holds the lease, a second one leaves at once.
    const release = await acquireTerminalTurnSettlementLease(root);
    expect(release).not.toBeNull();
    expect(await settleTerminalTurns(root)).toBe(0);
    expect(await listTerminalTurnSettlements(root)).toMatchObject([{ attempts: 0 }]);
    // A held lease is no failure: the holder settles the requests.
    expect(await keptFailures(root)).toEqual([]);
    await release!();

    expect(await settleTerminalTurns(root)).toBe(0);
    expect(await listTerminalTurnSettlements(root)).toMatchObject([{ attempts: 1 }]);
    // pli_47954897: the request's failure is kept, and the run itself did not fail.
    expect(await keptFailures(root)).toMatchObject([
      {
        step: "request",
        failures: 1,
        code: expect.stringContaining("git_ignored_paths_unavailable"),
      },
    ]);
    await settleTerminalTurns(root);
    expect(await listTerminalTurnSettlements(root)).toMatchObject([{ attempts: 2 }]);
    await settleTerminalTurns(root);
    expect(await listTerminalTurnSettlements(root)).toEqual([]);
    expect(await readTerminalTurnSettlementDrops(root)).toMatchObject({ attempts_exhausted: 1 });
    expect(await events(root, ["terminal.turn.observed"])).toHaveLength(0);
    expect(await keptFailures(root)).toMatchObject([{ step: "request", failures: 3 }]);
    // With no request waiting, no kept failure holds a turn back any more.
    expect(await settleTerminalTurns(root)).toBe(0);
    expect(await keptFailures(root)).toEqual([]);
  }, 60_000);

  it("keeps a run that could not open the store for the attention report, until one settles", async () => {
    const root = await repository(12);
    await prompt(root, "turn-1");
    const [context] = await events(root, ["terminal.context.prepared"]);
    expect(await writeTerminalTurnSettlement(root, request(context!.eventId, root))).toBe(true);
    const restore = await setStoreAside(root);

    await expect(settleTerminalTurns(root)).rejects.toThrow();
    // The run failed before any request, so none used an attempt.
    expect(await listTerminalTurnSettlements(root)).toMatchObject([{ attempts: 0 }]);
    const [failure] = await keptFailures(root);
    expect(failure).toMatchObject({ step: "worker", failures: 1 });
    await expect(settleTerminalTurns(root)).rejects.toThrow();
    expect(await keptFailures(root)).toMatchObject([
      { step: "worker", failures: 2, firstAt: failure!.firstAt, code: failure!.code },
    ]);
    // The report itself reads the store, so it reads the kept failure once the store opens again.
    await restore();
    const shown = (await inspectOperatingAttention({ repositoryRoot: root })).items.filter(
      (item) => item.kind === "turn_settlement_failed",
    );
    expect(shown).toMatchObject([
      {
        itemId: "turn_settlement_failed:worker",
        step: "worker",
        code: failure!.code,
        failures: 2,
        requiresUserAction: false,
      },
    ]);

    expect(await settleTerminalTurns(root)).toBe(1);
    expect(await keptFailures(root)).toEqual([]);
    expect(
      (await inspectOperatingAttention({ repositoryRoot: root })).items.filter(
        (item) => item.kind === "turn_settlement_failed",
      ),
    ).toEqual([]);
  }, 60_000);

  it("keeps a lease it cannot write as a failure, never as a lease another worker holds", async () => {
    const root = await repository(12);
    await prompt(root, "turn-1");
    const [context] = await events(root, ["terminal.context.prepared"]);
    expect(await writeTerminalTurnSettlement(root, request(context!.eventId, root))).toBe(true);
    const directory = resolve(root, ".lervo/state/terminal-integration/turn-settlements");
    await chmod(directory, 0o500);
    try {
      await expect(settleTerminalTurns(root)).rejects.toMatchObject({ code: "EACCES" });
    } finally {
      await chmod(directory, 0o700);
    }
    expect(await keptFailures(root)).toMatchObject([
      { step: "worker", failures: 1, code: expect.stringContaining("EACCES") },
    ]);
    expect(await settleTerminalTurns(root)).toBe(1);
    expect(await keptFailures(root)).toEqual([]);
  }, 60_000);

  it.each([
    ["empty", ""],
    ["not JSON", "{not json"],
    ["not a lease", '{"pid":"x"}'],
  ])(
    "holds a lease file that is %s only while a lease may be that young, then replaces it (pli_5b5e70e6)",
    async (_name, bytes) => {
      const root = await repository(12);
      await prompt(root, "turn-1");
      const [context] = await events(root, ["terminal.context.prepared"]);
      expect(await writeTerminalTurnSettlement(root, request(context!.eventId, root))).toBe(true);
      const lease = resolve(
        root,
        ".lervo/state/terminal-integration/turn-settlements/.worker-lease.json",
      );
      // A worker that dies between creating its lease and writing it leaves such a file.
      await writeFile(lease, bytes);
      const now = new Date();

      // A worker may be writing it, so a young one is held, and holding is no failure.
      expect(await settleTerminalTurns(root, () => now)).toBe(0);
      expect(await listTerminalTurnSettlements(root)).toMatchObject([{ attempts: 0 }]);
      expect(await keptFailures(root)).toEqual([]);

      // Once older than any lease, by its own age, it is stale and replaced.
      const later = new Date(now.getTime() + 60 * 60 * 1000);
      expect(await settleTerminalTurns(root, () => later)).toBe(1);
      expect(await listTerminalTurnSettlements(root)).toEqual([]);
      expect(await exists(lease)).toBe(false);
      expect(await events(root, ["terminal.turn.observed"])).toHaveLength(1);
    },
    60_000,
  );

  it("keeps a lease it cannot read as a failure, never as a lease another worker holds", async () => {
    const root = await repository(12);
    await prompt(root, "turn-1");
    const [context] = await events(root, ["terminal.context.prepared"]);
    expect(await writeTerminalTurnSettlement(root, request(context!.eventId, root))).toBe(true);
    const lease = resolve(
      root,
      ".lervo/state/terminal-integration/turn-settlements/.worker-lease.json",
    );
    await writeFile(lease, "");
    await chmod(lease, 0o000);
    try {
      await expect(settleTerminalTurns(root)).rejects.toMatchObject({ code: "EACCES" });
    } finally {
      await chmod(lease, 0o600);
    }
    expect(await keptFailures(root)).toMatchObject([
      { step: "worker", failures: 1, code: expect.stringContaining("EACCES") },
    ]);
  }, 60_000);

  it.each([
    ["file", "{not json"],
    ["file", `{"schemaVersion":1,"steps":{},"pad":"${"x".repeat(20 * 1024)}"}`],
    ["shape", '{"schemaVersion":1,"steps":{"worker":{"code":1}}}'],
    ["shape", '{"schemaVersion":2,"steps":{}}'],
  ])(
    "shows a failure record that does not read (%s) as unknown until a run replaces it",
    async (reason, bytes) => {
      const root = await repository(12);
      await prompt(root, "turn-1");
      const [context] = await events(root, ["terminal.context.prepared"]);
      expect(await writeTerminalTurnSettlement(root, request(context!.eventId, root))).toBe(true);
      const record = resolve(root, TERMINAL_TURN_SETTLEMENT_FAILURES);
      await mkdir(dirname(record), { recursive: true });
      await writeFile(record, bytes);

      expect(await terminalTurnSettlementFailures.read(root)).toEqual({
        status: "unreadable",
        path: TERMINAL_TURN_SETTLEMENT_FAILURES,
        reason,
      });
      const shown = (await inspectOperatingAttention({ repositoryRoot: root })).items.filter(
        (item) => item.kind === "detached_run_record_unreadable",
      );
      expect(shown).toMatchObject([
        {
          itemId: "detached_run_record_unreadable:turn_settlement",
          worker: "turn_settlement",
          path: TERMINAL_TURN_SETTLEMENT_FAILURES,
          reason,
          requiresUserAction: false,
        },
      ]);

      expect(await settleTerminalTurns(root)).toBe(1);
      expect(await keptFailures(root)).toEqual([]);
      expect(
        (await inspectOperatingAttention({ repositoryRoot: root })).items.filter(
          (item) => item.kind === "detached_run_record_unreadable",
        ),
      ).toEqual([]);
    },
    60_000,
  );

  it("shows a failure record it cannot open as unknown", async () => {
    const root = await repository(12);
    const record = resolve(root, TERMINAL_TURN_SETTLEMENT_FAILURES);
    await mkdir(dirname(record), { recursive: true });
    await writeFile(record, '{"schemaVersion":1,"steps":{}}');
    await chmod(record, 0o000);
    try {
      expect(await terminalTurnSettlementFailures.read(root)).toMatchObject({
        status: "unreadable",
        reason: "file",
      });
    } finally {
      await chmod(record, 0o600);
    }
  }, 60_000);

  it("settles the session's open turn when the session starts again", async () => {
    const root = await repository(12);
    await prompt(root, "turn-1");
    const [first] = await events(root, ["terminal.context.prepared"]);
    await hook(root, {
      hook_event_name: "SessionStart",
      session_id: "settle-session",
      source: "resume",
    });
    const [request] = await listTerminalTurnSettlements(root);
    expect(request).toMatchObject({
      contextEventId: first?.eventId,
      ending: "session_start",
      afterObservationId: null,
    });
    expect(await settleTerminalTurns(root)).toBe(1);
    const [settled] = await events(root, ["terminal.turn.observed"]);
    expect(settled?.payload).toMatchObject({
      ending: "session_start",
      completionResult: "not_checked",
      repositoryChanged: false,
    });
  }, 60_000);
});

describe("the governance check of a turn that ended without a Stop (ADR-0862)", () => {
  const governance = ".lervo/state/turn-governance.json";
  const setAside = ".lervo/state/knowledge/set-aside";
  /** A directory where the record belongs, and a file where it would be moved aside to. */
  const blockGovernance = async (root: string) => {
    await rm(resolve(root, governance), { force: true });
    await mkdir(resolve(root, governance));
    await mkdir(dirname(resolve(root, setAside)), { recursive: true });
    await writeFile(resolve(root, setAside), "");
  };
  const unblockGovernance = async (root: string) => {
    await rm(resolve(root, governance), { recursive: true });
    await rm(resolve(root, setAside));
  };
  /** No governing document names login.ts. */
  const nameNothing = (root: string) => storeGoverningIndex(root, { "AGENTS.md": [] });

  it("records the turn's own paths and asks the same session to name them", async () => {
    const root = await repository(12);
    await nameNothing(root);
    await prompt(root, "turn-1");
    const [first] = await events(root, ["terminal.context.prepared"]);
    await writeFile(resolve(root, "login.ts"), "export const maximum = 1024;\n");
    await prompt(root, "turn-2", "Go on.");
    // Before the worker runs, the next turn puts the file back and writes another; the settled turn
    // still changed the first, and never the second.
    await writeFile(resolve(root, "login.ts"), "export const maximum = 64;\n");
    await writeFile(resolve(root, "later.ts"), "export const later = 1;\n");
    await nameNothing(root);
    expect(await settleTerminalTurns(root)).toBe(1);

    const state = await readTurnGovernance(root);
    expect(state?.turns).toMatchObject([
      { turnKey: first!.eventId, changedCount: 1, codePathCount: 1, namedPathCount: 0 },
    ]);
    expect(state?.pending).toMatchObject([{ unnamed: ["login.ts"], shownAt: null }]);
    expect(await readFile(resolve(root, governance), "utf8")).not.toContain("settle-session");
    expect(await prompt(root, "turn-3", "And this.")).toContain(
      "No governing document names login.ts, which an earlier turn of this session changed.",
    );
  }, 60_000);

  it("shows the same session the check its Stop recorded", async () => {
    const root = await repository(12);
    await prompt(root, "turn-1");
    await nameNothing(root);
    await writeFile(resolve(root, "login.ts"), "export const maximum = 1024;\n");
    await hook(root, {
      hook_event_name: "Stop",
      session_id: "settle-session",
      turn_id: "turn-1",
      last_assistant_message: "Done.",
    });
    expect((await readTurnGovernance(root))?.turns).toHaveLength(1);
    expect(await readFile(resolve(root, governance), "utf8")).not.toContain("settle-session");
    expect(await prompt(root, "turn-2", "Go on.")).toContain(
      "No governing document names login.ts",
    );
  }, 60_000);

  it("records a turn the session's restart ended", async () => {
    const root = await repository(12);
    await nameNothing(root);
    await prompt(root, "turn-1");
    await writeFile(resolve(root, "login.ts"), "export const maximum = 1024;\n");
    await hook(root, {
      hook_event_name: "SessionStart",
      session_id: "settle-session",
      source: "resume",
    });
    await nameNothing(root);
    expect(await settleTerminalTurns(root)).toBe(1);
    expect((await readTurnGovernance(root))?.turns).toMatchObject([
      { changedCount: 1, codePathCount: 1, namedPathCount: 0 },
    ]);
  }, 60_000);

  it("keeps a check it could not record as a failure and records it on the retry", async () => {
    const root = await repository(12);
    await nameNothing(root);
    await prompt(root, "turn-1");
    await writeFile(resolve(root, "login.ts"), "export const maximum = 1024;\n");
    await prompt(root, "turn-2", "Go on.");
    await nameNothing(root);
    await blockGovernance(root);
    await settleTerminalTurns(root);
    expect(await events(root, ["terminal.turn.observed"])).toHaveLength(1);
    expect(await listTerminalTurnSettlements(root)).toMatchObject([{ attempts: 1 }]);
    expect(await keptFailures(root)).toMatchObject([{ step: "request" }]);

    await unblockGovernance(root);
    await settleTerminalTurns(root);
    expect((await readTurnGovernance(root))?.turns).toMatchObject([
      { changedCount: 1, codePathCount: 1, namedPathCount: 0 },
    ]);
    expect(await events(root, ["terminal.turn.observed"])).toHaveLength(1);
    expect(await listTerminalTurnSettlements(root)).toEqual([]);
    expect(await keptFailures(root)).toEqual([]);
  }, 60_000);

  it("retries a check whose snapshots are gone and whose file changed again", async () => {
    const root = await repository(12);
    await nameNothing(root);
    await prompt(root, "turn-1");
    await writeFile(resolve(root, "login.ts"), "export const maximum = 1024;\n");
    await prompt(root, "turn-2", "Go on.");
    await nameNothing(root);
    await blockGovernance(root);
    await settleTerminalTurns(root);
    await unblockGovernance(root);
    const snapshots = resolve(root, ".lervo/state/terminal-integration/prepared-snapshots");
    const names = (await readdir(snapshots)).filter((name) => name.endsWith(".json"));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) await rm(resolve(snapshots, name));
    await writeFile(resolve(root, "login.ts"), "export const maximum = 64;\n");

    await settleTerminalTurns(root);
    expect((await readTurnGovernance(root))?.turns).toMatchObject([
      { changedCount: 1, codePathCount: 1, namedPathCount: 0 },
    ]);
    expect(await listTerminalTurnSettlements(root)).toEqual([]);
    expect(await keptFailures(root)).toEqual([]);
  }, 60_000);

  it("keeps the owed check on disk before the check runs, for a worker that dies in it", async () => {
    const root = await repository(12);
    await nameNothing(root);
    await prompt(root, "turn-1");
    await writeFile(resolve(root, "login.ts"), "export const maximum = 1024;\n");
    await prompt(root, "turn-2", "Go on.");
    await nameNothing(root);
    let settling: Promise<number> | undefined;
    // The check waits for this lock, so the worker stands between the turn's record and its check.
    await withPrivateFileLock(resolve(root, governance), async () => {
      settling = settleTerminalTurns(root);
      await vi.waitFor(
        async () => expect(await events(root, ["terminal.turn.observed"])).toHaveLength(1),
        { timeout: 20_000, interval: 50 },
      );
      expect(await listTerminalTurnSettlements(root)).toMatchObject([
        { attempts: 0, owedCheck: { changedPaths: ["login.ts"] } },
      ]);
    });
    expect(await settling).toBe(1);
    expect(await listTerminalTurnSettlements(root)).toEqual([]);
  }, 60_000);

  // A session start leaves the turn open, so the next prompt asks to settle it again.
  it.each([
    { then: "the next prompt", stops: false },
    { then: "a late Stop and the next prompt", stops: true },
  ])(
    "owes nothing when a turn settled at a session start is asked for again by $then",
    async ({ stops }) => {
      const root = await repository(12);
      await nameNothing(root);
      await prompt(root, "turn-1");
      const [first] = await events(root, ["terminal.context.prepared"]);
      await writeFile(resolve(root, "login.ts"), "export const maximum = 1024;\n");
      await hook(root, {
        hook_event_name: "SessionStart",
        session_id: "settle-session",
        source: "resume",
      });
      await nameNothing(root);
      expect(await settleTerminalTurns(root)).toBe(1);
      await writeFile(resolve(root, "later.ts"), "export const later = 1;\n");
      if (stops)
        await hook(root, {
          hook_event_name: "Stop",
          session_id: "settle-session",
          turn_id: "turn-1",
          last_assistant_message: "Done.",
        });
      await prompt(root, "turn-2", "Go on.");
      expect(await listTerminalTurnSettlements(root)).toMatchObject([
        { contextEventId: first!.eventId, attempts: 0 },
      ]);

      expect(await settleTerminalTurns(root)).toBe(0);
      expect(await listTerminalTurnSettlements(root)).toEqual([]);
      expect(await keptFailures(root)).toEqual([]);
      expect((await readTurnGovernance(root))?.turns).toMatchObject([
        { turnKey: first!.eventId, changedCount: 1 },
      ]);
    },
    60_000,
  );

  it.each([
    { how: "a pull", merge: ["merge", "-q", "--ff-only", "upstream"] },
    { how: "a merge still waiting", merge: ["merge", "-q", "--no-commit", "--no-ff", "upstream"] },
  ])(
    "does not count what the next turn committed on a file $how brought in",
    async (brought) => {
      const root = await repository(12);
      const git = (args: string[], at?: Date) =>
        promisify(execFile)(
          "git",
          ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
          {
            cwd: root,
            env: {
              ...process.env,
              ...(at === undefined ? {} : { GIT_COMMITTER_DATE: at.toISOString() }),
            },
          },
        );
      await git(["checkout", "-qb", "upstream"]);
      await writeFile(resolve(root, "login.ts"), "export const maximum = 128;\n");
      await git(["commit", "-qam", "upstream", "--no-verify"], new Date(Date.now() - 3_600_000));
      await git(["checkout", "-q", "main"]);
      await nameNothing(root);
      await prompt(root, "turn-1");
      await git(brought.merge);
      await writeFile(resolve(root, "own.ts"), "export const own = 1;\n");
      await prompt(root, "turn-2", "Go on.");
      await writeFile(resolve(root, "login.ts"), "export const maximum = 256;\n");
      await git(["commit", "-qam", "next", "--no-verify"], new Date(Date.now() + 30_000));
      await nameNothing(root);

      expect(await settleTerminalTurns(root, () => new Date(Date.now() + 60_000))).toBe(1);
      expect((await readTurnGovernance(root))?.pending).toMatchObject([{ unnamed: ["own.ts"] }]);
      expect((await readTurnGovernance(root))?.turns).toMatchObject([{ changedCount: 1 }]);
    },
    60_000,
  );

  it("keeps and reads the owed check of a turn that changed hundreds of files", async () => {
    const root = await repository(12);
    await prompt(root, "turn-1");
    const [context] = await events(root, ["terminal.context.prepared"]);
    const first = request(context!.eventId, root);
    expect(await writeTerminalTurnSettlement(root, first)).toBe(true);
    const changedPaths = Array.from(
      { length: 500 },
      (_, index) => `packages/repository-knowledge/src/generated/changed-module-${index}.ts`,
    );
    const owed = { ...first, owedCheck: { changedPaths } };
    // The bound was 16 KiB before a request kept its turn's paths.
    expect(Buffer.byteLength(JSON.stringify(owed))).toBeGreaterThan(16 * 1024);
    await rewriteTerminalTurnSettlement(root, owed);
    expect(await listTerminalTurnSettlements(root)).toEqual([owed]);
  }, 60_000);
});

describe("turn evidence for cached-base and Stop-less turns (schema 17, ADR-0669)", () => {
  const base = "Lervo cached base context, prepared earlier: zebra-quartz base text.";
  const digestOf = (session: string) =>
    `sha256:${createHash("sha256").update(`claude\0${session}`).digest("hex")}`;
  const say = (cwd: string, session: string, text: string) =>
    hook(cwd, { hook_event_name: "UserPromptSubmit", session_id: session, prompt: text });
  const stop = (cwd: string, session: string) =>
    hook(cwd, { hook_event_name: "Stop", session_id: session, last_assistant_message: "Done." });

  /**
   * A whole second `seconds` after `iso`. `utimes` passes a Date as fractional seconds, which
   * cannot hold every millisecond exactly; the hook truncates the stored mtime, so a time such as
   * `…23.020` could read back as `…23.019`. Whole seconds survive the round trip.
   */
  const secondsAfter = (iso: string, seconds: number) =>
    new Date((Math.floor(Date.parse(iso) / 1000) + seconds) * 1000);

  /** What launcher version 9 leaves when it answers `session`'s prompt from the cache at `at`. */
  async function cachedPrompt(session: string, at: Date, content: string | null = base) {
    const directory = terminalCachedBaseDirectory();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const file = resolve(directory, `${terminalCachedBaseNameDigest(session)}.turn`);
    const digest =
      content === null ? null : `sha256:${createHash("sha256").update(content).digest("hex")}`;
    await writeFile(
      file,
      digest === null ? "" : JSON.stringify({ reason: "declined_busy", age: 90_000, digest }),
      { mode: 0o600 },
    );
    await utimes(file, at, at);
    return digest;
  }

  async function sandbox(schema: number) {
    const root = await repository(schema);
    // The launcher keeps its store under the home directory; keep this test's apart.
    vi.stubEnv("HOME", dirname(root));
    return root;
  }

  const markerPath = (root: string, session: string) =>
    resolve(
      root,
      ".lervo/state/terminal-integration/open-turns",
      `ses_${digestOf(session).slice("sha256:".length)}.json`,
    );

  it("records a cached-base turn at its Stop once, claiming only the delivery", async () => {
    const root = await sandbox(17);
    await say(root, "cached-a", "Raise the zebra-quartz limit.");
    await writeFile(resolve(root, "login.ts"), "export const zebraQuartzContent = 1;\n");
    await stop(root, "cached-a");
    const [context] = await events(root, ["terminal.context.prepared"]);
    const delivered = secondsAfter(context!.occurredAt, 2);
    const digest = await cachedPrompt("cached-a", delivered);
    await stop(root, "cached-a");
    // A retried Stop, or a served one followed by an in-process one, adds nothing.
    await stop(root, "cached-a");

    const recorded = await events(root, ["terminal.turn.cached_base_observed"]);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      schemaVersion: 17,
      runId: context!.runId,
      sessionId: context!.sessionId,
      actor: { kind: "provider", provider: "claude" },
      payload: {
        providerSessionDigest: digestOf("cached-a"),
        contextStatus: "cached_base_delivered",
        baseDeliveryReason: "declined_busy",
        baseContentDigest: digest,
        basePreparedAt: new Date(delivered.getTime() - 90_000).toISOString(),
        baseDeliveredAt: delivered.toISOString(),
        providerInjectionStatus: "unobserved",
        providerUseStatus: "unknown",
        repositoryObservation: "unobserved",
        repositoryUnobservedReason: "no_prepared_snapshot",
      },
    });
    for (const field of ["selectionStatus", "loadingStatus", "selectedCount", "repositoryChanged"])
      expect(recorded[0]!.payload).not.toHaveProperty(field);
    // Only the first turn, which its own Stop observed, has a turn record.
    expect(await events(root, ["terminal.turn.observed"])).toHaveLength(1);

    // No prompt text, base text, or file content enters any record.
    const storage = await openProjectStorage(root);
    try {
      const all = JSON.stringify(storage.events.list({ limit: 1000 }));
      for (const secret of ["zebra-quartz", "zebraQuartz", "Raise the", "cached base context"])
        expect(all).not.toContain(secret);
    } finally {
      await storage.close();
    }
  }, 60_000);

  /** The link a turn record of `writer` carries for `session` (ADR-0898): none below schema 32. */
  const linkOf = (writer: number, session: string) =>
    writer < 32
      ? undefined
      : {
          sessionDigest: `sha256:${createHash("sha256").update(session).digest("hex")}`,
          startSeq: expect.any(Number) as number,
        };

  it.each([17, 32])(
    "settles the turn a cached-base prompt ended, once, with its change unobserved (writer %i)",
    async (writer) => {
      const root = await sandbox(writer);
      await say(root, "cached-b", "Raise it.");
      const [first] = await events(root, ["terminal.context.prepared"]);
      // The owner interrupts turn 1, which changed a file; the launcher answers turn 2 from the cache.
      await writeFile(resolve(root, "login.ts"), "export const maximum = 1024;\n");
      const delivered = secondsAfter(first!.occurredAt, 1);
      await cachedPrompt("cached-b", delivered);
      await stop(root, "cached-b");

      const [settled] = await events(root, ["terminal.turn.observed"]);
      expect(settled).toMatchObject({
        eventId: settledTerminalTurnEventId(first!.eventId),
        // The turn ended at the cached-base prompt, whichever hook records it.
        occurredAt: delivered.toISOString(),
        schemaVersion: writer,
        payload: {
          contextEventId: first?.eventId,
          ending: "next_prompt",
          completionResult: "not_checked",
          lifecycleStatus: "not_inspected",
          repositoryObservation: "unobserved",
          repositoryUnobservedReason: "cached_base_boundary",
        },
      });
      for (const field of ["repositoryChanged", "repositoryRevisionBefore", "finalWorkstreamId"])
        expect(settled!.payload).not.toHaveProperty(field);
      expect(settled!.payload.knowledgeLink).toEqual(linkOf(writer, "cached-b"));
      expect(await events(root, ["terminal.turn.cached_base_observed"])).toHaveLength(1);
      expect(await events(root, ["repository.change.completed"])).toEqual([]);
      expect(await exists(markerPath(root, "cached-b"))).toBe(false);

      // The next prepared prompt finds nothing left to settle and requests nothing.
      await say(root, "cached-b", "Go on.");
      expect(await listTerminalTurnSettlements(root)).toEqual([]);
      expect(await events(root, ["terminal.turn.observed"])).toHaveLength(1);
    },
    60_000,
  );

  it.each([17, 32])(
    "settles it at the next prepared prompt when the cached-base turn's Stop never ran (writer %i)",
    async (writer) => {
      const root = await sandbox(writer);
      await say(root, "cached-c", "Raise it.");
      const [first] = await events(root, ["terminal.context.prepared"]);
      // An older launcher's empty turn file still dates the cached-base prompt.
      const delivered = secondsAfter(first!.occurredAt, 1);
      await cachedPrompt("cached-c", delivered, null);
      await say(root, "cached-c", "Go on.");

      expect(await listTerminalTurnSettlements(root)).toEqual([]);
      const [settled] = await events(root, ["terminal.turn.observed"]);
      expect(settled).toMatchObject({
        eventId: settledTerminalTurnEventId(first!.eventId),
        // The same time its Stop would have recorded: the cached-base prompt's delivery.
        occurredAt: delivered.toISOString(),
        payload: { ending: "next_prompt", repositoryUnobservedReason: "cached_base_boundary" },
      });
      expect(settled!.payload.knowledgeLink).toEqual(linkOf(writer, "cached-c"));
      expect(await settleTerminalTurns(root)).toBe(0);
      expect(await events(root, ["terminal.turn.cached_base_observed"])).toEqual([]);
    },
    60_000,
  );

  it("still settles it inline when the hook reads a half-written turn file", async () => {
    const root = await sandbox(17);
    await say(root, "cached-torn", "Raise it.");
    const [first] = await events(root, ["terminal.context.prepared"]);
    await cachedPrompt("cached-torn", secondsAfter(first!.occurredAt, 1));
    // The launcher writes the file in place; a hook can read it before the write completes.
    const file = resolve(
      terminalCachedBaseDirectory(),
      `${terminalCachedBaseNameDigest("cached-torn")}.turn`,
    );
    const delivered = (await stat(file)).mtime;
    await writeFile(file, '{"reason":"declined_bu', { mode: 0o600 });
    await utimes(file, delivered, delivered);
    await say(root, "cached-torn", "Go on.");

    // No schema-12 snapshot request: the delivery is known even though its content is not.
    expect(await listTerminalTurnSettlements(root)).toEqual([]);
    const [settled] = await events(root, ["terminal.turn.observed"]);
    expect(settled).toMatchObject({
      eventId: settledTerminalTurnEventId(first!.eventId),
      payload: { ending: "next_prompt", repositoryUnobservedReason: "cached_base_boundary" },
    });
  }, 60_000);

  it("never lets another session settle a session's open turn", async () => {
    const root = await sandbox(17);
    await say(root, "owner-session", "Raise it.");
    const [first] = await events(root, ["terminal.context.prepared"]);
    const later = new Date(Date.parse(first!.occurredAt) + 1000);
    // Another session's cached-base turn ends with a Stop, and that session prompts again.
    await cachedPrompt("other-session", later);
    await stop(root, "other-session");
    await say(root, "other-session", "Something else.");
    await cachedPrompt("other-session", new Date(Date.now() + 1000));
    await stop(root, "other-session");

    expect(await exists(markerPath(root, "owner-session"))).toBe(true);
    expect(
      (await events(root, ["terminal.turn.observed"])).filter(
        (event) => event.payload.contextEventId === first!.eventId,
      ),
    ).toEqual([]);
    expect(
      (await listTerminalTurnSettlements(root)).filter(
        (item) => item.contextEventId === first!.eventId,
      ),
    ).toEqual([]);
    expect(await events(root, ["terminal.turn.cached_base_observed"])).toHaveLength(2);
  }, 60_000);

  it.each([17, 32])(
    "expires a turn whose session never returned, after six hours only (writer %i)",
    async (writer) => {
      const root = await sandbox(writer);
      await say(root, "crashed-session", "Raise it.");
      await say(root, "recent-session", "Raise it too.");
      const [crashed, recent] = await events(root, ["terminal.context.prepared"]);
      const age = async (session: string, hours: number) => {
        const path = markerPath(root, session);
        const marker = JSON.parse(await readFile(path, "utf8")) as { openedAt: string };
        const openedAt = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
        await writeFile(path, `${JSON.stringify({ ...marker, openedAt })}\n`, { mode: 0o600 });
        return openedAt;
      };
      const openedAt = await age("crashed-session", 7);
      await age("recent-session", 5);
      await say(root, "third-session", "Unrelated.");

      const observed = await events(root, ["terminal.turn.observed"]);
      expect(observed).toHaveLength(1);
      expect(observed[0]).toMatchObject({
        eventId: settledTerminalTurnEventId(crashed!.eventId),
        occurredAt: new Date(Date.parse(openedAt) + 6 * 60 * 60 * 1000).toISOString(),
        payload: {
          contextEventId: crashed?.eventId,
          ending: "expired",
          repositoryObservation: "unobserved",
          repositoryUnobservedReason: "no_end_snapshot",
        },
      });
      expect(observed[0]!.payload.knowledgeLink).toEqual(linkOf(writer, "crashed-session"));
      expect(await exists(markerPath(root, "crashed-session"))).toBe(false);
      expect(await exists(markerPath(root, "recent-session"))).toBe(true);
      expect(recent).toBeDefined();
      // A Stop that arrives after the expiry adds no second record, but still passes the
      // lifecycle inspection and the gate: its stage observation names the expired turn.
      await stop(root, "crashed-session");
      expect(await events(root, ["terminal.turn.observed"])).toHaveLength(1);
      const stopStages = (await events(root, ["execution.stages.observed"])).filter(
        (event) =>
          event.payload.terminalHook === "Stop" &&
          event.payload.terminalObservationId === crashed!.payload.observationId,
      );
      expect(stopStages).toHaveLength(1);
      expect(JSON.stringify(stopStages[0]!.payload)).toContain('"lifecycle_inspection"');
    },
    60_000,
  );

  it("records nothing new below writer schema 17", async () => {
    const root = await sandbox(16);
    await say(root, "older-writer", "Raise it.");
    const [first] = await events(root, ["terminal.context.prepared"]);
    await cachedPrompt("older-writer", secondsAfter(first!.occurredAt, 1));
    await stop(root, "older-writer");
    expect(
      await events(root, ["terminal.turn.observed", "terminal.turn.cached_base_observed"]),
    ).toEqual([]);
    // As before ADR-0669, the next prepared prompt requests the settlement with its snapshot.
    await say(root, "older-writer", "Go on.");
    const [request] = await listTerminalTurnSettlements(root);
    expect(request).toMatchObject({ contextEventId: first?.eventId, ending: "next_prompt" });
  }, 60_000);
});
