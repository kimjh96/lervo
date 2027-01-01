// ADR-0981: a `Stop` that could neither check a turn nor keep its check for later says so where the
// repository's attention report shows it, whatever an earlier `Stop` of the turn told the agent.
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { reconcileAtStop } from "../src/conversation-turn-reconciliation.js";
import { inspectOperatingAttention } from "../src/operating-attention-inspection.js";
import { runServedTerminalHook } from "../src/terminal-context-served-hook.js";
import { turnCheckWaitOf, turnCheckWaitsPath } from "../src/turn-check-waits.js";
import {
  keepUncheckedTurn,
  readUncheckedTurns,
  UNCHECKED_TURNS,
} from "../src/unchecked-turn-record.js";
import { claimFixture, type ClaimFixture } from "./conversation-claim-fixture.js";
import { limitedTo } from "./hook-delivery-fixture.js";

const DAY_MS = 24 * 60 * 60 * 1000;
let app: ClaimFixture;
let registry: string;
let kept: string;

beforeEach(async () => {
  app = await claimFixture();
  registry = resolve(app.root, "state/repositories.json");
  kept = await readFile(registry, "utf8");
}, 60_000);

afterEach(async () => {
  await app.cleanup();
});

/** The second conversation's `Stop`, with what it said on its hook's error output. */
async function stop(stopHookActive: boolean) {
  const said: string[] = [];
  const reason = await reconcileAtStop({
    provider: "claude",
    providerSessionId: app.second.sessionId,
    workingDirectory: app.second.worktree,
    stopHookActive,
    startedAt: performance.now(),
    stderr: (message) => said.push(message),
  });
  return { reason, errors: said.join("") };
}

/** Neither the check nor its wait can work: the registry does not read, a folder is in the way. */
async function breakBoth() {
  await writeFile(registry, "{");
  await rm(turnCheckWaitsPath(), { force: true });
  await mkdir(turnCheckWaitsPath(), { recursive: true });
}

async function shown() {
  const report = await inspectOperatingAttention({ repositoryRoot: app.repository });
  return report.items.filter(({ kind }) =>
    ["turn_left_unchecked", "unchecked_turns_unreadable"].includes(kind),
  );
}

it("shows a turn whose last check and wait both failed until the session is checked", async () => {
  // The first Stop is checked, and another hook holds the turn, so no message names a failure.
  expect((await stop(false)).reason).toBeNull();
  expect(await shown()).toEqual([]);
  await writeFile(resolve(app.second.worktree, "src/z.ts"), "export const z = 1;\n");
  await breakBoth();
  expect(await stop(true)).toEqual({ reason: null, errors: "" });
  expect(await shown()).toMatchObject([
    {
      kind: "turn_left_unchecked",
      path: app.second.worktree,
      code: "repository_registry_invalid",
      actionOwner: "agent",
      requiresUserAction: false,
    },
  ]);
  // A Stop that is still unchecked keeps it; one that is checked drops it.
  await stop(true);
  expect(await shown()).toHaveLength(1);
  await writeFile(registry, kept);
  await stop(false);
  expect(await shown()).toEqual([]);
}, 60_000);

it("says why a checked turn could not drop the session's kept one, which stays shown", async () => {
  await breakBoth();
  await stop(true);
  await writeFile(registry, kept);
  const folder = dirname(resolve(app.repository, UNCHECKED_TURNS));
  await chmod(folder, 0o500);
  try {
    const { reason, errors } = await stop(false);
    expect(reason).toBeNull();
    expect(errors).toContain("unchecked_turn_not_dropped (unchecked_turn_unrecorded)");
  } finally {
    await chmod(folder, 0o700);
  }
  expect(await shown()).toHaveLength(1);
}, 60_000);

it("keeps no such turn when the wait was recorded", async () => {
  await writeFile(registry, "{");
  await stop(true);
  expect(await turnCheckWaitOf(turnCheckWaitsPath(), app.second.sessionId)).not.toBeNull();
  expect(await readUncheckedTurns(app.repository, new Date())).toEqual({
    status: "read",
    turns: [],
  });
}, 60_000);

it("says it in the hook's error output when the repository cannot keep it either", async () => {
  await breakBoth();
  await mkdir(resolve(app.repository, UNCHECKED_TURNS), { recursive: true });
  const { reason, errors } = await stop(true);
  expect(reason).toBeNull();
  expect(errors).toContain("turn_left_unchecked (repository_registry_invalid)");
  expect(errors).toContain("git status");
}, 60_000);

it("says it in a served Stop's answer, and nothing of it on the host's log", async () => {
  await breakBoth();
  await mkdir(resolve(app.repository, UNCHECKED_TURNS), { recursive: true });
  const { sessionId, worktree } = app.second;
  const late = vi.fn();
  const written = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    const answer = await runServedTerminalHook(
      {
        version: 1,
        kind: "stop",
        runtime: `sha256:${"a".repeat(64)}`,
        cwd: worktree,
        args: ["--provider", "claude", "--contract", "2"],
        environment: {} as never,
        elapsed: 1,
        input: JSON.stringify({
          hook_event_name: "Stop",
          session_id: sessionId,
          stop_hook_active: true,
        }),
      },
      late,
    );
    await answer.drain!();
    expect(answer.stderr).toContain("turn_left_unchecked (repository_registry_invalid)");
    expect(answer.stderr).toContain(sessionId);
    const logged = written.mock.calls.map(([text]) => String(text)).join("");
    expect(logged).not.toContain(sessionId);
    expect(late).not.toHaveBeenCalled();
  } finally {
    written.mockRestore();
  }
}, 60_000);

it("keeps one turn per session for seven days and never reads a broken record as none", async () => {
  const at = new Date("2026-12-26T00:00:00.000Z");
  const turn = (sessionId: string, code: string) =>
    keepUncheckedTurn(app.second.worktree, { sessionId, code, unrecorded: "EISDIR" }, at);
  await turn("first", "workforce_busy");
  await turn("second", "workforce_busy");
  await turn("first", "checkout_unreadable");
  const read = (days: number) =>
    readUncheckedTurns(app.repository, new Date(at.getTime() + days * DAY_MS));
  expect(await read(6.9)).toMatchObject({
    turns: [{ sessionId: "second" }, { sessionId: "first", code: "checkout_unreadable" }],
  });
  expect(await read(7)).toEqual({ status: "read", turns: [] });

  const record = resolve(app.repository, UNCHECKED_TURNS);
  await mkdir(dirname(record), { recursive: true });
  const undated = { sessionId: "a", path: "/a", code: "b", unrecorded: "c", recordedAt: "then" };
  for (const broken of [
    "{",
    JSON.stringify({ schemaVersion: 1, turns: [{ sessionId: "first" }] }),
    JSON.stringify({ schemaVersion: 1, turns: [undated] }),
  ]) {
    await writeFile(record, broken);
    expect(await shown()).toMatchObject([
      { kind: "unchecked_turns_unreadable", path: UNCHECKED_TURNS },
    ]);
    // Writing over it would read the turns it holds as none.
    await expect(turn("third", "workforce_busy")).rejects.toMatchObject({
      code: "unchecked_turns_unreadable",
    });
    expect(await readFile(record, "utf8")).toBe(broken);
  }
}, 60_000);

it("names the checkout and not the session, and a checked turn drops only its own session's", async () => {
  const at = new Date();
  const unchecked = { code: "workforce_busy", unrecorded: "EISDIR" };
  // A hook may run in any folder of the checkout, and the whole checkout is unchecked.
  const folder = resolve(app.second.worktree, "src");
  await keepUncheckedTurn(folder, { sessionId: "another-session", ...unchecked }, at);
  const [other, ...more] = await shown();
  expect(more).toEqual([]);
  await keepUncheckedTurn(folder, { sessionId: app.second.sessionId, ...unchecked }, at);
  const both = await shown();
  expect(both).toMatchObject([{ path: app.second.worktree }, { path: app.second.worktree }]);
  expect(new Set(both.map(({ itemId }) => itemId)).size).toBe(2);
  expect(JSON.stringify(both)).not.toContain("another-session");
  expect(JSON.stringify(both)).not.toContain(app.second.sessionId);
  await stop(false);
  // The report orders its items by ID, so which of the two comes first is chance.
  expect((await shown()).map(({ itemId }) => itemId)).toEqual([other?.itemId]);
}, 60_000);

it("drops the oldest turn past 64", async () => {
  const at = new Date("2026-12-26T00:00:00.000Z");
  const record = resolve(app.repository, UNCHECKED_TURNS);
  const turns = Array.from({ length: 64 }, (_, index) => ({
    sessionId: `session-${index}`,
    path: app.second.worktree,
    code: "workforce_busy",
    unrecorded: "EISDIR",
    recordedAt: at.toISOString(),
  }));
  await mkdir(dirname(record), { recursive: true });
  await writeFile(record, JSON.stringify({ schemaVersion: 1, turns }));
  const newest = { sessionId: "newest", code: "workforce_busy", unrecorded: "EISDIR" };
  await keepUncheckedTurn(app.second.worktree, newest, at);
  const reading = await readUncheckedTurns(app.repository, at);
  const sessions = reading.status === "read" ? reading.turns.map((turn) => turn.sessionId) : [];
  expect(sessions).toEqual([...turns.slice(1).map((turn) => turn.sessionId), "newest"]);
}, 60_000);

it("shows a record it is not allowed to open as unreadable", async () => {
  const folder = dirname(resolve(app.repository, UNCHECKED_TURNS));
  await mkdir(folder, { recursive: true });
  await chmod(folder, 0o000);
  try {
    expect(await shown()).toMatchObject([{ kind: "unchecked_turns_unreadable" }]);
  } finally {
    await chmod(folder, 0o700);
  }
}, 60_000);

// pli_c3162d6f: a limit outside the table that gives tests ample ones held turns on a slow machine.
it("takes the time a Stop's reconciliation has from the hook limits", async () => {
  expect((await stop(false)).reason).toBeNull();
  limitedTo({ stopReconciliation: 0 });
  expect((await stop(false)).reason).toContain("reconciliation_deadline_exceeded");
});
