// ADR-0981: a turn whose conversation Lervo could not find, or whose claims it could not settle,
// ends unverified or names its conflicts, and is never taken as checked.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { coreLinkHandlers } from "../src/application-serve-command.js";
import { defaultClaimingConversationPorts } from "../src/claim-conversation.js";
import { claimLogPath } from "../src/claim-log.js";
import {
  reconcileConversationTurn,
  type TurnReconciliationInput,
} from "../src/conversation-turn-reconciliation.js";
import {
  reconcileExitedSession,
  reconcileWaitingSession,
} from "../src/hosted-session-reconciliation.js";
import { hostedLaunchRecordsPath } from "../src/hosted-launch-records.js";
import { parseTerminalHookIngress } from "../src/terminal-hook-input.js";
import { turnCheckWaitOf, turnCheckWaitsPath } from "../src/turn-check-waits.js";
import { answerClaimHook } from "../src/write-claims.js";
import { claimFixture, type ClaimFixture } from "./conversation-claim-fixture.js";

const NOTHING = { blockReason: null, reconciliation: null };
let app: ClaimFixture;

beforeEach(async () => {
  app = await claimFixture();
}, 60_000);

afterEach(async () => {
  await app.cleanup();
});

/** The second conversation's turn end, as its `Stop` checks it. */
function turn(final: boolean, input: Partial<TurnReconciliationInput> = {}) {
  return reconcileConversationTurn({
    provider: "claude",
    providerSessionId: app.second.sessionId,
    workingDirectory: app.second.worktree,
    final,
    deadline: performance.now() + 30_000,
    waitsPath: turnCheckWaitsPath(),
    ...input,
  });
}

/** What the session host's log gets while the second session's exit is recorded. */
async function exitLog(): Promise<string> {
  const written = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    await Promise.allSettled([coreLinkHandlers.recordSessionExit(app.second.sessionId, 1)]);
    return written.mock.calls.map(([text]) => String(text)).join("");
  } finally {
    written.mockRestore();
  }
}

const waiting = () => turnCheckWaitOf(turnCheckWaitsPath(), app.second.sessionId);

it("leaves a turn unverified while the registry does not read, and checks it once it does", async () => {
  const registry = resolve(app.root, "state/repositories.json");
  const kept = await readFile(registry, "utf8");
  await writeFile(registry, "{");
  const first = await turn(false);
  expect(first.blockReason).toContain(first.unverified);
  expect(first.reconciliation).toEqual({ status: "deferred", code: first.unverified });
  expect(await waiting()).toBeNull();
  expect((await turn(true)).blockReason).toBeNull();
  expect(await waiting()).toMatchObject({ code: first.unverified, uncommittedPaths: null });
  await writeFile(registry, kept);
  expect((await turn(false)).reconciliation).toMatchObject({ status: "reconciled" });
  expect(await waiting()).toBeNull();
});

it("leaves a turn unverified when finding its conversation fails or never ends", async () => {
  const failing = {
    ...defaultClaimingConversationPorts,
    launchOfSession: () => Promise.reject(new Error("unread")),
  };
  expect((await turn(false, { ports: failing })).blockReason).toContain("claim_deferred");
  const hanging = {
    ...defaultClaimingConversationPorts,
    launchOfSession: () => new Promise<never>(() => undefined),
  };
  const late = await turn(true, { ports: hanging, deadline: performance.now() + 100 });
  expect(late.unverified).toBe("reconciliation_deadline_exceeded");
  expect(await waiting()).toMatchObject({ code: "reconciliation_deadline_exceeded" });
  // The resident tries again only on a deferral, and the exit says what it could not check.
  for (const check of [reconcileWaitingSession, reconcileExitedSession])
    expect(await check(app.second.sessionId, failing)).toMatchObject({
      reconciliation: { status: "deferred", code: "claim_deferred" },
      unverified: "claim_deferred",
    });
});

it("says the remedy a failure names when it kept the turn's conversation from being found", async () => {
  const remedy = "Remove the file at the lock's path and try again.";
  const ports = {
    ...defaultClaimingConversationPorts,
    launchOfSession: () =>
      Promise.reject(Object.assign(new Error(remedy), { code: "workforce_lock_left", remedy })),
  };
  const { blockReason } = await turn(false, { ports });
  expect(blockReason).toContain("workforce_lock_left");
  expect(blockReason).toContain(remedy);
});

it("takes an unreadable launch file for a failure, and a session without a launch for none", async () => {
  expect(await reconcileWaitingSession("unknown")).toEqual(NOTHING);
  expect(await reconcileExitedSession("unknown")).toEqual(NOTHING);
  await writeFile(hostedLaunchRecordsPath(), "{");
  for (const check of [reconcileWaitingSession, reconcileExitedSession])
    expect((await check(app.second.sessionId)).unverified).toBe("hosted_launches_unreadable");
});

it("says why it checked nothing of a session whose provider it has no check for", async () => {
  const path = hostedLaunchRecordsPath();
  const file = JSON.parse(await readFile(path, "utf8")) as {
    records: {
      sessionId: string;
      provider: string;
      access?: string | undefined;
      agentId?: string;
    }[];
  };
  const launch = file.records.find(({ sessionId }) => sessionId === app.second.sessionId)!;
  launch.provider = "another-provider";
  await writeFile(path, JSON.stringify(file));
  const code = "turn_check_provider_unsupported";
  expect(await exitLog()).toContain(
    `session_exit_unchecked (${code}): Lervo could not check what session ${app.second.sessionId} changed before it exited. It has no check for this session's provider and does not try again, so look at the uncommitted changes in its worktree with \`git status\`.\n`,
  );
  expect(await waiting()).toBeNull();
  // A wait an earlier failure left ends with the code told, not as a finished check.
  expect(await reconcileWaitingSession(app.second.sessionId)).toEqual({
    blockReason: null,
    reconciliation: { status: "deferred", code },
    unverified: code,
  });
  // A session that only reads changed nothing to check.
  const { access } = launch;
  launch.access = "read";
  await writeFile(path, JSON.stringify(file));
  expect(await reconcileExitedSession(app.second.sessionId)).toEqual(NOTHING);
  // Nor is there anything to check for a session that no agent runs.
  launch.access = access;
  delete launch.agentId;
  await writeFile(path, JSON.stringify(file));
  expect(await reconcileExitedSession(app.second.sessionId)).toEqual(NOTHING);
});

it("records an exit it could not check until the session's next check, and logs its code", async () => {
  const launches = await readFile(hostedLaunchRecordsPath(), "utf8");
  await writeFile(hostedLaunchRecordsPath(), "{");
  expect(await exitLog()).toContain(
    `session_exit_unchecked (hosted_launches_unreadable): Lervo could not check what session ${app.second.sessionId} changed before it exited. It checks again when the session is opened.\n`,
  );
  const kept = { code: "hosted_launches_unreadable", exited: true, uncommittedPaths: null };
  expect(await waiting()).toMatchObject(kept);
  // No turn of an exited session checks again by itself, so its wait outlives the others' hour.
  const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  expect(await turnCheckWaitOf(turnCheckWaitsPath(), app.second.sessionId, nextWeek)).toMatchObject(
    kept,
  );
  await writeFile(hostedLaunchRecordsPath(), launches);
  expect((await turn(false)).reconciliation).toMatchObject({ status: "reconciled" });
  expect(await waiting()).toBeNull();
});

it("records an exit that could not find its conversation, and an exit that checks drops no wait", async () => {
  const { second } = app;
  await writeFile(resolve(second.worktree, "src/z.ts"), "export const z = 1;\n");
  const registry = resolve(app.root, "state/repositories.json");
  const known = await readFile(registry, "utf8");
  await writeFile(registry, "{");
  const { unverified } = await reconcileExitedSession(second.sessionId);
  expect(await waiting()).toMatchObject({ code: unverified, exited: true });
  await writeFile(registry, known);
  expect((await reconcileExitedSession(second.sessionId)).unverified).toBeUndefined();
  // The exit has nobody to tell, so the wait stays for the check that tells the agent.
  expect(await waiting()).toMatchObject({ code: unverified });
});

it("says why an unchecked turn could not be kept for a later check", async () => {
  await rm(turnCheckWaitsPath(), { force: true });
  await mkdir(turnCheckWaitsPath(), { recursive: true });
  const registry = resolve(app.root, "state/repositories.json");
  await writeFile(registry, "{");
  // The first `Stop` keeps no wait, so there is nothing it could not keep.
  expect(await turn(false)).not.toHaveProperty("unrecorded");
  const unrecorded = "turn_check_wait_unrecorded";
  expect(await turn(true)).toMatchObject({ unrecorded });
  expect(await reconcileExitedSession(app.second.sessionId)).toMatchObject({ unrecorded });
  // A launch file that does not read fails before the conversation's own check starts.
  await writeFile(hostedLaunchRecordsPath(), "{");
  expect(await exitLog()).toContain(
    `It could not record that check for later either (${unrecorded}), so look at the uncommitted changes in its worktree with \`git status\`.\n`,
  );
});

it("has nothing to check outside every project, or for a project this host does not register", async () => {
  const outside = { providerSessionId: "own", workingDirectory: app.root };
  expect(await turn(false, outside)).toEqual(NOTHING);
  const registry = resolve(app.root, "state/repositories.json");
  const value = JSON.parse(await readFile(registry, "utf8")) as { repositories: unknown[] };
  await writeFile(registry, JSON.stringify({ ...value, repositories: [] }));
  expect(await turn(false)).toEqual(NOTHING);
});

it("names every conflict when the claim log cannot settle, and leaves the final run waiting", async () => {
  const { first, second } = app;
  const parsed = parseTerminalHookIngress(
    JSON.stringify({
      hook_event_name: "PreToolUse",
      session_id: first.sessionId,
      tool_name: "Write",
      tool_input: { file_path: resolve(first.worktree, "src/a.ts"), content: "x" },
      tool_use_id: "toolu_1",
      cwd: first.worktree,
    }),
  );
  if (parsed.event !== "PreToolUse") throw new Error("not a pre-tool input");
  expect(await answerClaimHook(parsed, "claude", first.worktree)).toBe("");
  await writeFile(resolve(second.worktree, "src/a.ts"), "export const a = 2;\n");
  const conflict = "`src/a.ts` is claimed by Arin (Developer)";

  const holder = new DatabaseSync(claimLogPath());
  try {
    holder.exec("BEGIN EXCLUSIVE");
    expect((await turn(false)).blockReason).toContain(conflict);
    const ended = await turn(true);
    expect(ended).toMatchObject({ blockReason: null, unverified: "workforce_busy" });
    expect(await waiting()).toMatchObject({
      code: "workforce_busy",
      uncommittedPaths: ["src/a.ts"],
    });
    expect((await reconcileWaitingSession(second.sessionId)).blockReason).toContain(conflict);
  } finally {
    holder.exec("ROLLBACK");
    holder.close();
  }
  // Once the log settles, the conflict blocks once more, since no entry held it, and then no more.
  expect((await turn(false)).blockReason).toContain(conflict);
  expect(await waiting()).toBeNull();
  expect((await turn(false)).blockReason).toBeNull();
});
