// Waits until the time watch named something new (ADR-1224), so that whoever gives the work on rests
// until then. Silence of the watch itself ends the wait too: it is not the same as nothing growing.
import { TIME_WATCH_WORKFLOW } from "./ci-time-state.mjs";
import { findingText } from "./ci-time-text.mjs";

const HOUR_MS = 3_600_000;
const POLL_MS = HOUR_MS / 4;
/** Two sweeps and an hour, for a start that GitHub puts off. */
const SILENT_MS = 13 * HOUR_MS;

export const AWAIT_EXITS = Object.freeze({ found: 0, silent: 2, nothing: 3 });

/** How long one wait lasts: under the 23 hours that a handed wait of Lervo may take. */
export const DEFAULT_WAIT_HOURS = 22;

const attempt = (read) =>
  read().then(
    (state) => ({ state }),
    (error) => ({ state: null, failure: error.message }),
  );
const clock = (time) => new Date(time).toISOString();

const foundText = (added, last) =>
  [
    ...added.map(findingText),
    `Give each to the agent of its first pull request. Then wait with --after ${last}.`,
  ].join("\n\n");

/** `heard` is when the last sweep that was read ended, or `null` when none was. */
function silentText({ heard, began, failure = "GitHub holds no newer state." }) {
  const since =
    heard === null
      ? `no sweep of the time watch could be read since ${clock(began)}`
      : `the last sweep of the time watch that could be read ended ${clock(heard)}`;
  return `ci_time_watch_silent: ${since}, so growth would stay unseen. ${failure} Open the runs of ${TIME_WATCH_WORKFLOW}.`;
}

/**
 * `read()` answers the newest state or `null`, and may fail for a while. Answers `{ exit, text }`.
 * `after` is the number of the last finding that was given on already.
 */
export async function awaitFindings({ read, after, hours, now, sleep }) {
  const began = now();
  let heard = null;
  for (;;) {
    const { state, failure } = await attempt(read);
    if (state !== null) {
      const added = state.findings.filter(({ id }) => id > after);
      if (added.length > 0)
        return { exit: AWAIT_EXITS.found, text: foundText(added, state.lastFinding) };
      heard = Date.parse(state.sweptAt);
    }
    const over = now() - began >= hours * HOUR_MS;
    if (now() - (heard ?? began) >= SILENT_MS || (over && heard === null))
      return { exit: AWAIT_EXITS.silent, text: silentText({ heard, began, failure }) };
    if (over)
      return {
        exit: AWAIT_EXITS.nothing,
        text: `Nothing new grew after finding ${after}. The last sweep ended ${clock(heard)}. Wait again with --after ${after}.`,
      };
    await sleep(POLL_MS);
  }
}
