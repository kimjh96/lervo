// One request to CI, to repeat tests or to try removable parts, from its turn to its result
// (ADR-1142).
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  MAXIMUM_PATCH_CHARACTERS,
  REPEAT_WORKFLOW,
  RESULT_ARTIFACT,
  RESULT_FILE,
} from "./repeat-tests-contract.mjs";
import { describeResult, exitCodeOf } from "./repeat-tests-result.mjs";
import {
  askedText,
  changeTooLargeText,
  noResultText,
  notStartedText,
  resultMissingText,
  runNotSeenText,
  startedText,
  waitingText,
} from "./repeat-tests-text.mjs";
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
      log(waitingText(minutes(waited), reason, recent));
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
    if (run !== undefined && !shown) log(startedText(run.html_url));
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
    return { exitCode: 2, text: noResultText(String(error.message).split("\n")[0]) };
  }
}

/**
 * Asks the workflow for one run and answers the text and exit code to end with. `inputs` are the
 * workflow's without its title, which starts with `kind`. `download` puts an artifact of a run in a
 * folder and answers that folder, and `read` answers the text and exit code of the result in it.
 */
export async function askRun({
  api,
  repository,
  id,
  kind,
  inputs,
  asked,
  notStarted = notStartedText,
  read,
  withinMs,
  download,
  log,
  now = Date.now,
  sleep = defaultSleep,
}) {
  const { length } = inputs.patch;
  if (length > MAXIMUM_PATCH_CHARACTERS)
    return { exitCode: 2, text: changeTooLargeText(length, MAXIMUM_PATCH_CHARACTERS) };
  const clock = { log, now, sleep };
  const waited = await waitForTurn({ api, repository, withinMs, ...clock });
  if (waited === null) return { exitCode: 2, text: notStarted(minutes(withinMs)) };
  const title = runTitle(id, waited, kind);
  await api(`repos/${repository}/actions/workflows/${REPEAT_WORKFLOW}/dispatches`, {
    method: "POST",
    body: { ref: MAIN, inputs: { title, ...inputs } },
  });
  log(asked(minutes(waited)));
  const run = await completedRun({ api, repository, title, ...clock });
  if (run === null) return { exitCode: 2, text: runNotSeenText };
  let result;
  try {
    result = JSON.parse(readFileSync(join(download(run.id, RESULT_ARTIFACT), RESULT_FILE), "utf8"));
  } catch (error) {
    return {
      exitCode: 2,
      text: resultMissingText({
        conclusion: run.conclusion,
        url: run.html_url,
        cause: error.message,
      }),
    };
  }
  return read(result);
}

/** Asks for the repetitions of `request`. */
export function askRepetition({ request, ...asking }) {
  const { id, base, patch, files, times, build } = request;
  return askRun({
    ...asking,
    id,
    inputs: {
      base,
      patch,
      files: JSON.stringify(files),
      times: String(times),
      build: String(build),
      trial: "",
    },
    asked: (waited) => askedText(times, files.length, waited),
    read: (result) => ({ exitCode: exitCodeOf(result), text: describeResult(result) }),
  });
}
