// One request to repeat tests on CI, from its turn to its result (ADR-1142).
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  MAXIMUM_PATCH_CHARACTERS,
  REPEAT_WORKFLOW,
  RESULT_ARTIFACT,
  RESULT_FILE,
} from "./repeat-tests-contract.mjs";
import { describeResult, exitCodeOf } from "./repeat-tests-result.mjs";
import { readTurn, repeatRuns, runTitle } from "./repeat-tests-turn.mjs";

const TURN_PAUSE_MS = 120_000;
const RUN_PAUSE_MS = 30_000;
/** GitHub shows a dispatched run within seconds; after this long none came. */
const APPEARS_WITHIN_MS = 5 * 60_000;
/** The same reason to wait is said again after this long. */
const SAY_AGAIN_MS = 10 * 60_000;
const MAIN = "main";

const defaultSleep = (ms) => new Promise((done) => setTimeout(done, ms));
const minutes = (ms) => Math.round(ms / 60_000);

/** Waits for the turn and answers how long that took, or null when `withinMs` ran out. */
async function waitForTurn({ api, repository, withinMs, log, now, sleep }) {
  const began = now();
  let said = { reason: null, at: 0 };
  for (;;) {
    const { ready, reason, recent } = await readTurn({ api, repository });
    const waited = now() - began;
    if (ready) return waited;
    if (waited >= withinMs) return null;
    if (reason !== said.reason || now() - said.at >= SAY_AGAIN_MS) {
      const before =
        recent.length === 0
          ? "how long it takes is unknown"
          : `the last ${recent.length} waited ${recent.join(", ")} min`;
      log(`waiting for ${minutes(waited)} min: ${reason}; ${before}`);
      said = { reason, at: now() };
    }
    await sleep(Math.min(TURN_PAUSE_MS, withinMs - waited));
  }
}

/** The run GitHub made for the title, once it is complete; null when none appeared. */
async function completedRun({ api, repository, title, log, now, sleep }) {
  const asked = now();
  let shown = false;
  for (;;) {
    const run = (await repeatRuns({ api, repository })).find(
      ({ display_title: name }) => name === title,
    );
    if (run === undefined && now() - asked > APPEARS_WITHIN_MS) return null;
    if (run !== undefined && !shown) log(`started: ${run.html_url}`);
    shown ||= run !== undefined;
    if (run?.status === "completed") return run;
    await sleep(RUN_PAUSE_MS);
  }
}

/** What `ask` answers, or the exit code 2 and its error in one line: an error is no test's failure. */
export async function orNoResult(ask) {
  try {
    return await ask();
  } catch (error) {
    return { exitCode: 2, text: `repeat_no_result: ${String(error.message).split("\n")[0]}` };
  }
}

/**
 * Asks for `request` and answers the text and exit code to end with. `download` puts an artifact of a
 * run in a folder and answers that folder.
 */
export async function askRepetition({
  api,
  repository,
  request,
  withinMs,
  download,
  log,
  now = Date.now,
  sleep = defaultSleep,
}) {
  const { id, base, patch, files, times, build } = request;
  if (patch.length > MAXIMUM_PATCH_CHARACTERS)
    return {
      exitCode: 2,
      text: `change_too_large: ${patch.length} characters packed, at most ${MAXIMUM_PATCH_CHARACTERS}. Push the branch, so that only what differs from it goes along.`,
    };
  const clock = { log, now, sleep };
  const waited = await waitForTurn({ api, repository, withinMs, ...clock });
  if (waited === null)
    return {
      exitCode: 2,
      text: `repeat_not_started: no turn in ${minutes(withinMs)} min; nothing ran`,
    };
  const title = runTitle(id, waited);
  await api(`repos/${repository}/actions/workflows/${REPEAT_WORKFLOW}/dispatches`, {
    method: "POST",
    body: {
      ref: MAIN,
      inputs: {
        title,
        base,
        patch,
        files: JSON.stringify(files),
        times: String(times),
        build: String(build),
      },
    },
  });
  log(`asked for ${times} repetition(s) of ${files.length} file(s) after ${minutes(waited)} min`);
  const run = await completedRun({ api, repository, title, ...clock });
  if (run === null)
    return { exitCode: 2, text: "repeat_run_not_seen: GitHub shows no run for the request" };
  let result;
  try {
    result = JSON.parse(readFileSync(join(download(run.id, RESULT_ARTIFACT), RESULT_FILE), "utf8"));
  } catch (error) {
    return {
      exitCode: 2,
      text: `repeat_result_missing: the run ended as ${run.conclusion}, see ${run.html_url} (${error.message})`,
    };
  }
  return { exitCode: exitCodeOf(result), text: describeResult(result) };
}
