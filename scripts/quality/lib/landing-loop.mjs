// The one part of a landing command that runs the starting checkout's code (ADR-1080): it loads the
// driver of `main` before each turn and pauses as long as that driver says. It decides nothing else.
import { LandingCodeError } from "./landing-code.mjs";
import { failedStepLine, landingOutcome } from "./landing-notices.mjs";

/** How many times in a row `main`'s code may be unreadable before the command ends. */
const UNREAD_LIMIT = 15;
const UNREAD_PAUSE_MS = 120_000;
const defaultSleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Runs the command `args` to its outcome; `load` answers the driver of `main` as it is now. */
export async function driveLanding({ load, args, log, sleep = defaultSleep }) {
  let turn = null;
  for (let unread = 0; ;) {
    let driver;
    try {
      driver = await load();
      unread = 0;
    } catch (error) {
      if (!(error instanceof LandingCodeError)) throw error;
      const outcome = landingOutcome("codeUnread", { cause: error.message, asked: turn !== null });
      // Before the request is written there is nothing to go on with.
      if (turn === null || (unread += 1) >= UNREAD_LIMIT) return outcome;
      log(failedStepLine(`${outcome.code}: ${error.message}`));
      await sleep(UNREAD_PAUSE_MS);
      continue;
    }
    turn = await (turn === null ? driver.start(args) : driver.turn(turn.state));
    if (turn.outcome) return turn.outcome;
    if (turn.pauseMs > 0) await sleep(turn.pauseMs);
  }
}
