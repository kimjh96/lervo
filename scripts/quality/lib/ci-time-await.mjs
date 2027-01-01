// Waits until the time watch named something new (ADR-1224), so that whoever gives the work on rests
// until then. A watch that reads nothing ends the wait too, also when its sweeps end: what was not read
// did not stay as it was.
import { TIME_WATCH_WORKFLOW } from "./ci-time-state.mjs";
import { findingText } from "./ci-time-text.mjs";

const HOUR_MS = 3_600_000;
const POLL_MS = HOUR_MS / 4;
/**
 * What a sweep reads, each with how long it may go unread. Jobs: two sweeps and an hour, for a start
 * that GitHub puts off. Files: on a day without a merge only the daily run tests everything, so a
 * day, that run, and a sweep after it.
 */
const PARTS = Object.freeze([
  { part: "files", silentMs: 32 * HOUR_MS, says: "file times of the whole runs of main" },
  { part: "jobs", silentMs: 13 * HOUR_MS, says: "job times of landings and main" },
]);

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

const readText = ({ says, at }, began) =>
  at === null ? `no ${says} were read since ${clock(began)}` : `${says} were last read ${at}`;
const noteText = (notes) => notes.map((note) => `\n- ${note}`).join("");

/** When each part was read, by the newest state or `null` without one. */
const partsOf = (state) => PARTS.map((one) => ({ ...one, at: state?.readAt[one.part] ?? null }));

function silentText({ silent, began, notes, failure = "GitHub holds no newer state." }) {
  const unread = silent.map((one) => readText(one, began)).join("; ");
  return `ci_time_watch_silent: ${unread}, so growth would stay unseen. ${failure} Open the runs of ${TIME_WATCH_WORKFLOW}.${noteText(notes)}`;
}

/**
 * `read()` answers the newest state or `null`, and may fail for a while. Answers `{ exit, text }`.
 * `after` is the number of the last finding that was given on already.
 */
export async function awaitFindings({ read, after, hours, now, sleep }) {
  const began = now();
  let newest = null;
  for (;;) {
    const { state, failure } = await attempt(read);
    newest = state ?? newest;
    const added = newest?.findings.filter(({ id }) => id > after) ?? [];
    if (added.length > 0)
      return { exit: AWAIT_EXITS.found, text: foundText(added, newest.lastFinding) };
    const over = now() - began >= hours * HOUR_MS;
    const notes = newest?.notes ?? [];
    const parts = partsOf(newest);
    const silent = parts.filter(
      ({ at, silentMs }) =>
        now() - (at === null ? began : Date.parse(at)) >= silentMs || (over && at === null),
    );
    if (silent.length > 0)
      return { exit: AWAIT_EXITS.silent, text: silentText({ silent, began, notes, failure }) };
    if (over) {
      const lastRead = parts.map((one) => readText(one, began)).join("; ");
      return {
        exit: AWAIT_EXITS.nothing,
        text: `Nothing new grew after finding ${after}; ${lastRead}. Wait again with --after ${after}.${noteText(notes)}`,
      };
    }
    await sleep(POLL_MS);
  }
}
