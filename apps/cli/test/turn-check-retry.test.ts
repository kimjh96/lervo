// A turn that ended before Lervo could check its changes: the resident checks again itself and
// resumes the agent, or says the work waits on Lervo and names its files (#819).
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type TurnReconciliation } from "../src/conversation-turn-reconciliation.js";
import { reconcileWaitingSession } from "../src/hosted-session-reconciliation.js";
import { readEnvelope } from "../src/room-envelope.js";
import { RoomLink } from "../src/room-link.js";
import {
  TURN_CHECK_DELAYS_MS,
  TURN_CHECK_SUSPENDED_MS,
  TurnCheckRetries,
  type TurnCheckRetryPorts,
  checkedMessage,
} from "../src/turn-check-retry.js";
import {
  holdTurnCheckWaitUntilResumed,
  recordTurnCheckWait,
  TURN_CHECK_WAIT_MS,
  turnCheckWaitOf,
  type TurnCheckWait,
} from "../src/turn-check-waits.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { parseTerminalHookIngress } from "../src/terminal-hook-input.js";
import { createTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { answerClaimHook } from "../src/write-claims.js";
import { claimFixture, type ClaimFixture } from "./conversation-claim-fixture.js";

const wait: TurnCheckWait = {
  sessionId: "s-ciel",
  workspaceId: "wsp_1",
  code: "workforce_busy",
  uncommittedPaths: ["src/a.ts", "src/b.ts"],
  uncommittedCount: 2,
  recordedAt: "2026-11-30T00:00:00.000Z",
};

const deferred: TurnReconciliation = {
  blockReason: null,
  reconciliation: { status: "deferred", code: "reconcile_unavailable" },
};

function reconciled(uncommittedPaths: readonly string[], blockReason: string | null = null) {
  return {
    blockReason,
    reconciliation: {
      status: "reconciled",
      changedPathCount: uncommittedPaths.length,
      claimedPaths: [],
      conflicts: [],
      overflow: false,
      leaseRegenerated: false,
      releasedPaths: [],
      uncommittedPaths,
    },
  } satisfies TurnReconciliation;
}

/** Ports whose timers run only when the test says so, and whose checks answer in order. */
function harness(answers: TurnReconciliation[], options: { delivers?: boolean } = {}) {
  let waiting: TurnCheckWait | null = wait;
  const timers: { run: () => void; delayMs: number; cancelled: boolean }[] = [];
  const delivered: string[] = [];
  const held: string[] = [];
  const ports: TurnCheckRetryPorts = {
    wait: async () => waiting,
    clear: async () => {
      waiting = null;
    },
    holdUntilResumed: async (sessionId) => {
      held.push(sessionId);
      if (waiting !== null) waiting = { ...waiting, code: "agent_suspended" };
    },
    reconcile: async () => answers.shift() ?? deferred,
    deliver: (_sessionId, message) => {
      delivered.push(message);
      return options.delivers ?? true;
    },
    schedule: (run, delayMs) => {
      const timer = { run, delayMs, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  };
  const retries = new TurnCheckRetries(ports);
  /** Runs the newest timer, then lets its check settle. */
  const fire = async () => {
    const timer = timers.at(-1)!;
    expect(timer.cancelled).toBe(false);
    timer.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { retries, ports, timers, delivered, held, fire, waiting: () => waiting };
}

describe("checking again after a turn that ended unchecked", () => {
  it("checks after the turn's end and resumes the agent with its uncommitted work", async () => {
    const { retries, timers, delivered, fire, waiting } = harness([reconciled(["src/a.ts"])]);
    await retries.ended("s-ciel");
    expect(timers.map((timer) => timer.delayMs)).toEqual([TURN_CHECK_DELAYS_MS[0]]);
    await fire();
    expect(delivered).toEqual([
      "Lervo has now checked the changes your last turn left unchecked: nothing conflicts with other conversations' work, and `src/a.ts` is still uncommitted. If that work is finished, commit and land it now; otherwise end your turn saying what it waits on.",
    ]);
    expect(waiting()).toBeNull();
  });

  it("resumes the agent with the conflicts the check found", async () => {
    const { retries, delivered, fire } = harness([
      deferred,
      reconciled(["src/a.ts"], "Lervo found changes in this turn that conflict with other work."),
    ]);
    await retries.ended("s-ciel");
    await fire();
    expect(delivered).toEqual([]);
    await fire();
    expect(delivered).toEqual([
      "Lervo has now checked the changes your last turn left unchecked. Lervo found changes in this turn that conflict with other work.",
    ]);
  });

  it("ends the wait quietly when a deferred check lists nothing uncommitted (pli_da176abc)", async () => {
    // Each check still tries to narrow the lease; when the last one is deferred too, the wait ends
    // and no turn reaches the agent.
    const clean: TurnReconciliation = {
      blockReason: null,
      reconciliation: { status: "deferred", code: "workforce_busy", uncommittedPaths: [] },
    };
    const { retries, timers, delivered, fire, waiting } = harness(
      TURN_CHECK_DELAYS_MS.map(() => clean),
    );
    await retries.ended("s-ciel");
    for (const _delay of TURN_CHECK_DELAYS_MS) await fire();
    expect(timers.map((timer) => timer.delayMs)).toEqual([...TURN_CHECK_DELAYS_MS]);
    expect(delivered).toEqual([]);
    expect(waiting()).toBeNull();
  });

  it("checks a suspended agent's turn again until it is resumed, then tells it what remains (Bora, #1849)", async () => {
    // Only resuming lifts the claim's refusal, and a resumed agent has no turn of its own to check
    // with until a record changes, so the resident keeps checking and gives no turn meanwhile.
    const suspended: TurnReconciliation = {
      blockReason: null,
      reconciliation: {
        status: "deferred",
        code: "agent_suspended",
        uncommittedPaths: ["src/h.ts"],
      },
    };
    const { retries, timers, delivered, held, fire, waiting } = harness([
      suspended,
      suspended,
      reconciled(["src/h.ts"]),
    ]);
    await retries.ended("s-ciel");
    await fire();
    await fire();
    expect(delivered).toEqual([]);
    expect(waiting()).toMatchObject({
      code: "agent_suspended",
      uncommittedPaths: wait.uncommittedPaths,
    });
    await fire();
    expect(timers.map((timer) => timer.delayMs)).toEqual([
      TURN_CHECK_DELAYS_MS[0],
      TURN_CHECK_SUSPENDED_MS,
      TURN_CHECK_SUSPENDED_MS,
    ]);
    // The wait is kept until the resume once, not rewritten at every check.
    expect(held).toEqual(["s-ciel"]);
    expect(delivered).toEqual([checkedMessage(null, ["src/h.ts"])]);
    expect(waiting()).toBeNull();
  });

  it("counts the tries from the resume when the resumed agent's check is deferred again", async () => {
    const suspended: TurnReconciliation = {
      blockReason: null,
      reconciliation: { status: "deferred", code: "agent_suspended" },
    };
    const { retries, timers, fire } = harness([suspended]);
    await retries.ended("s-ciel");
    await fire();
    await fire();
    expect(timers.map((timer) => timer.delayMs)).toEqual([
      TURN_CHECK_DELAYS_MS[0],
      TURN_CHECK_SUSPENDED_MS,
      TURN_CHECK_DELAYS_MS[1],
    ]);
  });

  it("says the work waits on Lervo and names its files when the check still cannot run", async () => {
    const { retries, timers, delivered, fire, waiting } = harness([]);
    await retries.ended("s-ciel");
    for (let index = 0; index < TURN_CHECK_DELAYS_MS.length; index++) await fire();
    expect(timers.map((timer) => timer.delayMs)).toEqual(TURN_CHECK_DELAYS_MS);
    expect(delivered).toEqual([
      `Lervo still could not check the changes your last turn left unchecked (reconcile_unavailable), after ${TURN_CHECK_DELAYS_MS.length} tries. Your uncommitted work waits on Lervo, not on you. They are \`src/a.ts\` and \`src/b.ts\`. Commit the work that is finished, since a commit needs no check, and say in this conversation that the rest waits on Lervo's check.`,
    ]);
    expect(waiting()).toBeNull();
  });

  it("stays quiet when the check finds nothing uncommitted, and keeps a wait it could not deliver", async () => {
    const quiet = harness([reconciled([])]);
    await quiet.retries.ended("s-ciel");
    await quiet.fire();
    expect(quiet.delivered).toEqual([]);
    expect(quiet.waiting()).toBeNull();

    const unrouted = harness([reconciled(["src/a.ts"])], { delivers: false });
    await unrouted.retries.ended("s-ciel");
    await unrouted.fire();
    expect(unrouted.delivered).toHaveLength(1);
    expect(unrouted.waiting()).toEqual(wait);
  });

  it("drops a check's result when the session's new turn started while it ran", async () => {
    let finish: (answer: TurnReconciliation) => void = () => undefined;
    const { retries, ports, timers, delivered, waiting } = harness([]);
    ports.reconcile = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    await retries.ended("s-ciel");
    timers[0]!.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    retries.started("s-ciel");
    finish(
      reconciled(["src/a.ts"], "Lervo found changes in this turn that conflict with other work."),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The new turn's own Stop blocks on the conflict, since the check recorded no entry for it.
    expect(delivered).toEqual([]);
    expect(waiting()).toEqual(wait);
  });

  it("leaves a session's new turn to its own Stop", async () => {
    const { retries, timers, delivered } = harness([reconciled(["src/a.ts"])]);
    await retries.ended("s-ciel");
    retries.started("s-ciel");
    expect(timers[0]!.cancelled).toBe(true);
    expect(delivered).toEqual([]);
  });
});

describe("the waits a turn's end leaves", () => {
  it("keeps a suspended agent's wait past the hour another wait has (Bora, #1849)", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "turn-check-waits-")), "turn-check-waits.json");
    const at = new Date("2026-12-19T00:00:00.000Z");
    const later = new Date(at.getTime() + TURN_CHECK_WAIT_MS + 60_000);
    const paths = Array.from({ length: 40 }, (_, index) => `src/${index}.ts`);
    await recordTurnCheckWait(path, { ...wait, sessionId: "s-busy", uncommittedPaths: paths }, at);
    await recordTurnCheckWait(path, { ...wait, sessionId: "s-held", uncommittedPaths: paths }, at);
    await recordTurnCheckWait(
      path,
      { ...wait, sessionId: "s-suspended", code: "agent_suspended", uncommittedPaths: paths },
      at,
    );
    await holdTurnCheckWaitUntilResumed(path, "s-held", at);
    expect(await turnCheckWaitOf(path, "s-busy", later)).toBeNull();
    expect(await turnCheckWaitOf(path, "s-suspended", later)).toMatchObject({
      code: "agent_suspended",
    });
    // Held until the resume, it keeps what the turn's listing found.
    expect(await turnCheckWaitOf(path, "s-held", later)).toMatchObject({
      code: "agent_suspended",
      uncommittedCount: 40,
      recordedAt: at.toISOString(),
    });
  });
});

describe("Lervo's own turn in the room", () => {
  it("takes up a wait left before it started once the session opens, with no turn ending (Bora, #1849)", async () => {
    const tasks: Promise<void>[] = [];
    const timers: (() => void)[] = [];
    let waiting: TurnCheckWait | null = wait;
    const link = new RoomLink(
      () =>
        Promise.resolve({
          workspaceId: "wsp_1",
          projectId: "prj_1",
          agentId: "agt_ciel",
          team: [{ agentId: "agt_ciel", displayName: "Ciel", roleName: "Developer" }],
          sessions: new Map([["agt_ciel", "s-ciel"]]),
        }),
      (task) => void tasks.push(task),
      {
        wait: async () => waiting,
        clear: async () => {
          waiting = null;
        },
        holdUntilResumed: async () => undefined,
        reconcile: async () => reconciled(["src/a.ts"]),
        schedule: (run) => {
          timers.push(run);
          return () => undefined;
        },
      },
    );
    link.opened("d1", "s-ciel", true);
    while (tasks.length > 0) await Promise.all(tasks.splice(0));
    expect(timers).toHaveLength(1);
    timers[0]!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const [delivery] = link.output("d1", "s-ciel", []).deliveries ?? [];
    expect(delivery!.text).toContain("`src/a.ts` is still uncommitted");
    expect(waiting).toBeNull();
  });

  it("rides the next answer as a turn from Lervo to the session's agent", async () => {
    const tasks: Promise<void>[] = [];
    const timers: (() => void)[] = [];
    let waiting: TurnCheckWait | null = wait;
    const link = new RoomLink(
      () =>
        Promise.resolve({
          workspaceId: "wsp_1",
          projectId: "prj_1",
          agentId: "agt_ciel",
          team: [{ agentId: "agt_ciel", displayName: "Ciel", roleName: "Developer" }],
          sessions: new Map([["agt_ciel", "s-ciel"]]),
        }),
      (task) => void tasks.push(task),
      {
        wait: async () => waiting,
        clear: async () => {
          waiting = null;
        },
        holdUntilResumed: async () => undefined,
        reconcile: async () => reconciled(["src/a.ts"]),
        schedule: (run) => {
          timers.push(run);
          return () => undefined;
        },
      },
    );
    link.opened("d1", "s-ciel", true);
    await Promise.all(tasks.splice(0));
    const ended: HostedDecodedEvent = { kind: "status", event: "turn_finished" };
    expect(link.output("d1", "s-ciel", [ended]).deliveries ?? []).toEqual([]);
    await Promise.all(tasks.splice(0));
    timers[0]!();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const [delivery] = link.output("d1", "s-ciel", []).deliveries ?? [];
    expect(delivery).toMatchObject({
      workspaceId: "wsp_1",
      agentId: "agt_ciel",
      sessionId: "s-ciel",
    });
    expect(readEnvelope(delivery!.text)).toMatchObject({ from: "Lervo" });
    expect(delivery!.text).toContain("`src/a.ts` is still uncommitted");
    expect(waiting).toBeNull();
  });
});

/** The `Stop` hook's answer for `sessionId` in `worktree`. */
async function stopAt(sessionId: string, worktree: string, stopHookActive = false) {
  const stdout: string[] = [];
  await runTerminalHookCommand(
    ["--provider", "claude", "--contract", "2"],
    {
      cwd: worktree,
      stdout: (message) => stdout.push(message),
      stderr: () => undefined,
      stdin: async () =>
        JSON.stringify({
          hook_event_name: "Stop",
          session_id: sessionId,
          stop_hook_active: stopHookActive,
        }),
    },
    { createTerminalStageObservation },
  );
  return JSON.parse(stdout.join("")) as { decision?: string; reason?: string };
}

/** A `Write` of `path` in the session's worktree, as the claim hook answers it. */
function writeAt(sessionId: string, worktree: string, path: string) {
  const parsed = parseTerminalHookIngress(
    JSON.stringify({
      hook_event_name: "PreToolUse",
      session_id: sessionId,
      tool_name: "Write",
      tool_input: { file_path: resolve(worktree, path), content: "x" },
      tool_use_id: "toolu_1",
      cwd: worktree,
    }),
  );
  if (parsed.event !== "PreToolUse") throw new Error("not a pre-tool input");
  return answerClaimHook(parsed, "claude", worktree);
}

describe("a resident check against the real claim log (Orin, #823)", () => {
  let app: ClaimFixture;
  beforeEach(async () => {
    app = await claimFixture();
    // Arin's lease holds `src/a.ts`; Ciel changes it without a claim, and its turn ends unchecked.
    expect(await writeAt(app.first.sessionId, app.first.worktree, "src/a.ts")).toBe("");
    await writeFile(resolve(app.second.worktree, "src/a.ts"), "export const a = 2;\n");
  }, 60_000);
  afterEach(async () => {
    await app.cleanup();
  });

  /** Retries whose check is the resident's real one, with `deliver` and timers under test. */
  function realRetries(delivers: boolean) {
    const delivered: string[] = [];
    const timers: (() => void)[] = [];
    let during: (() => void) | undefined;
    let checked: (value: unknown) => void = () => undefined;
    const retries = new TurnCheckRetries({
      wait: async () => wait,
      clear: async () => undefined,
      holdUntilResumed: async () => undefined,
      reconcile: async (sessionId) => {
        // What happens while the check runs, such as the session's next turn starting.
        during?.();
        const result = await reconcileWaitingSession(sessionId);
        setTimeout(() => checked(result), 0);
        return result;
      },
      deliver: (_sessionId, message) => {
        delivered.push(message);
        return delivers;
      },
      schedule: (run) => {
        timers.push(run);
        return () => undefined;
      },
    });
    /** Runs the scheduled check and waits until it settled. */
    const fire = async (whileChecking?: () => void) => {
      during = whileChecking;
      const settled = new Promise((resolve) => {
        checked = resolve;
      });
      timers.shift()!();
      await settled;
    };
    return { retries, delivered, fire };
  }

  it("leaves the conflict to the next Stop when a new turn starts during the check", async () => {
    const { retries, delivered, fire } = realRetries(true);
    await retries.ended(app.second.sessionId);
    await fire(() => retries.started(app.second.sessionId));
    expect(delivered).toEqual([]);
    const next = await stopAt(app.second.sessionId, app.second.worktree);
    expect(next.decision).toBe("block");
    expect(next.reason).toContain("`src/a.ts` is claimed by Arin (Developer)");
  });

  it("leaves the conflict to the next Stop when the room cannot route Lervo's turn", async () => {
    const { retries, delivered, fire } = realRetries(false);
    await retries.ended(app.second.sessionId);
    await fire();
    expect(delivered).toHaveLength(1);
    const next = await stopAt(app.second.sessionId, app.second.worktree);
    expect(next.decision).toBe("block");
    expect(next.reason).toContain("`src/a.ts` is claimed by Arin (Developer)");
  });

  it("names a conflict the first Stop already blocked on, never saying nothing conflicts", async () => {
    expect((await stopAt(app.second.sessionId, app.second.worktree)).decision).toBe("block");
    const { retries, delivered, fire } = realRetries(true);
    await retries.ended(app.second.sessionId);
    await fire();
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toContain("`src/a.ts` is claimed by Arin (Developer)");
    expect(delivered[0]).not.toContain("nothing conflicts");
  });
});
