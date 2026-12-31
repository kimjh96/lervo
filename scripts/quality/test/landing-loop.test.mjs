import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { LandingCodeError } from "../lib/landing-code.mjs";
import { landingCommand } from "../lib/landing-driver.mjs";
import { driveLanding } from "../lib/landing-loop.mjs";

const landed = { code: "landing_landed", exitCode: 0, text: "" };
const unread = () => {
  throw new LandingCodeError("git ls-remote: no route");
};

/** Runs the loop over `loads`, one for each turn; the last one answers from then on. */
async function drive(loads) {
  const logs = [];
  const pauses = [];
  let turn = 0;
  const outcome = await driveLanding({
    load: async () => loads[Math.min(turn++, loads.length - 1)](),
    args: ["land"],
    log: (line) => logs.push(line),
    sleep: async (ms) => pauses.push(ms),
  });
  return { outcome, logs, pauses };
}

describe("the loop of a landing command (ADR-1080)", () => {
  it("gives the state of one version's turn to the next version, and pauses as told", async () => {
    const older = { start: async (args) => ({ state: { args }, pauseMs: 0 }) };
    const newer = {
      turn: async (state) =>
        state.seen ? { outcome: landed } : { state: { ...state, seen: true }, pauseMs: 5 },
    };
    const { outcome, pauses } = await drive([() => older, () => newer]);
    assert.deepEqual([outcome, pauses], [landed, [5]]);
  });

  it("asks for nothing when main's code cannot be read at the start", async () => {
    const { outcome, pauses } = await drive([unread]);
    assert.deepEqual([outcome.code, outcome.exitCode, pauses], ["landing_code_unread", 7, []]);
    assert.match(outcome.text, /no route/u);
    assert.doesNotMatch(outcome.text, /stays in the queue/u);
  });

  it("tries again later, and says so, when main's code cannot be read between two turns", async () => {
    const driver = {
      start: async () => ({ state: {}, pauseMs: 0 }),
      turn: async () => ({ outcome: landed }),
    };
    const once = await drive([() => driver, unread, () => driver]);
    assert.equal(once.outcome, landed);
    assert.match(once.logs[0], /^landing_look_failed: landing_code_unread: .*no route/u);
    const never = await drive([() => driver, unread]);
    assert.deepEqual([never.outcome.code, never.pauses.length], ["landing_code_unread", 14]);
    assert.match(never.outcome.text, /The request stays in the queue/u);
  });

  it("tells a driver that could not start from code that could not be read", async () => {
    const driver = { start: async () => ({ state: {}, pauseMs: 0 }) };
    const down = () => {
      throw new LandingCodeError("gh: no connection", "driverUnready");
    };
    const { outcome, pauses } = await drive([() => driver, down]);
    assert.deepEqual([outcome.code, pauses.length], ["landing_driver_unready", 14]);
  });

  it("reads each command, and none it does not know", () => {
    const head = "a".repeat(40);
    assert.deepEqual(
      landingCommand(["land", "--pull-request", "3", "--head", head, "--review", "pli_1"]),
      { mode: "land", number: 3, head, review: "pli_1", urgent: undefined },
    );
    const first = ["--review", "pli_1", "--urgent", "pli_2"];
    assert.equal(landingCommand(["land", "--head", head, ...first]).urgent, "pli_2");
    assert.equal(landingCommand(["withdraw", "--head", head]).mode, "withdraw");
    for (const args of [
      [],
      ["land"],
      ["withdraw", "--head", "a"],
      ["go"],
      ["land", "--other", "x"],
    ])
      assert.equal(landingCommand(args), null);
  });
});
