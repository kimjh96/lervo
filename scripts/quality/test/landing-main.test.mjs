import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { MAIN_STATE, mainState } from "../lib/landing-main.mjs";
import { CANCELLED_RUN, SILENCE_LIMIT_HOURS } from "../lib/landing-verdict.mjs";

const time = (minute) => new Date(minute * 60_000).toISOString();
const run = (minute, conclusion) => ({
  status: conclusion ? "completed" : "in_progress",
  conclusion: conclusion ?? null,
  created_at: time(minute),
  updated_at: time(minute),
});
const passed = (minute) => run(minute, "success");
const broken = (minute) => run(minute, "failure");
const superseded = (minute) => run(minute, CANCELLED_RUN);
/** `main` for a landing that opened at minute 10 and ended at minute 30, newest run first. */
const stateOf = (runs, now = 40) =>
  mainState({ runs: runs.toReversed(), from: time(10), to: time(30), now: now * 60_000 });

describe("what main was worth while a landing was tested (ADR-1047)", () => {
  it("reads two pushes of one second in the order of their runs", () => {
    const [first, second] = [
      { ...broken(5), id: 1 },
      { ...passed(5), id: 2 },
    ];
    assert.equal(stateOf([first, second]), MAIN_STATE.passed);
    assert.equal(
      stateOf(
        [
          { ...first, id: 2 },
          { ...second, id: 1 },
        ].toReversed(),
      ),
      MAIN_STATE.undecided,
    );
  });

  it("is cleared only when every commit the landing may have stood on passed", () => {
    assert.equal(stateOf([broken(1), passed(5)]), MAIN_STATE.passed);
    assert.equal(stateOf([passed(5), passed(20)]), MAIN_STATE.passed);
    assert.equal(stateOf([passed(5), run(20)]), MAIN_STATE.undecided);
    assert.equal(stateOf([run(5), passed(20)]), MAIN_STATE.undecided);
    // A commit from after the landing's end says nothing about it.
    assert.equal(stateOf([passed(5), broken(35)]), MAIN_STATE.passed);
  });

  it("lets the next run with a verdict answer for a superseded one", () => {
    assert.equal(stateOf([passed(5), superseded(20), passed(35)]), MAIN_STATE.passed);
    assert.equal(stateOf([superseded(5), superseded(35), run(36)]), MAIN_STATE.undecided);
    assert.equal(stateOf([superseded(5), broken(35)]), MAIN_STATE.undecided);
    assert.equal(stateOf([superseded(5), broken(35), passed(38)]), MAIN_STATE.repaired);
  });

  it("takes a pass without the whole suite for no verdict (ADR-1187)", () => {
    const partial = (minute) => ({ ...passed(minute), whole: false });
    const whole = (minute) => ({ ...passed(minute), whole: true });
    assert.equal(stateOf([partial(5)]), MAIN_STATE.undecided);
    assert.equal(stateOf([partial(5), partial(20), whole(35)]), MAIN_STATE.passed);
    // The mark of a broken `main` ends with a whole run, not with a landing's word.
    assert.equal(stateOf([broken(5), partial(35)]), MAIN_STATE.undecided);
    assert.equal(stateOf([broken(5), partial(35), whole(38)]), MAIN_STATE.repaired);
  });

  it("waits for the repair of a broken main, however the run failed", () => {
    for (const conclusion of ["failure", "timed_out", "startup_failure"]) {
      assert.equal(stateOf([run(5, conclusion)]), MAIN_STATE.undecided, conclusion);
      assert.equal(stateOf([run(5, conclusion), run(35)]), MAIN_STATE.undecided, conclusion);
      assert.equal(stateOf([run(5, conclusion), passed(35)]), MAIN_STATE.repaired, conclusion);
    }
  });

  it("says that no run answers, once none goes on for long enough or the list ends too early", () => {
    const limit = 5 + SILENCE_LIMIT_HOURS * 60;
    assert.equal(stateOf([superseded(5)], limit - 1), MAIN_STATE.undecided);
    assert.equal(stateOf([superseded(5)], limit), MAIN_STATE.unverified);
    assert.equal(stateOf([passed(20)]), MAIN_STATE.unverified);
    assert.equal(stateOf([]), MAIN_STATE.unverified);
  });
});
