// A test clock that never crosses UTC midnight within a test (CI started two runs at 23:54 UTC,
// and freshness's daily budget reset under them). Close to midnight it runs behind the real clock;
// otherwise it is the real clock. It keeps real elapsed time, so a test's cycles stay in order
// whether they take an explicit time or the fixture's default. A test that uses this clock must
// take every time from it: a suspicion stamped with `new Date()` is newer than a cycle's assessment
// while the clocks differ, so the assessment no longer settles it.
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** How far ahead of its start a test may look and still be on the same UTC day. */
export const SAME_DAY_MINUTES_AHEAD = 90;
/** Real time a test file may take before the last look ahead. */
const RUN_MINUTES = 30;
const margin = (SAME_DAY_MINUTES_AHEAD + RUN_MINUTES) * MINUTE;
const shift = DAY - (Date.now() % DAY) < margin ? margin : 0;

/** Now, on the test clock, in milliseconds. */
export function testNow(): number {
  return Date.now() - shift;
}

/** A time later on the same UTC day. It refuses one this clock cannot keep on that day. */
export function minutesAhead(count: number): Date {
  if (count > SAME_DAY_MINUTES_AHEAD)
    throw new RangeError(
      `${count} minutes ahead may be the next UTC day; the test clock keeps ${SAME_DAY_MINUTES_AHEAD}.`,
    );
  return new Date(testNow() + count * MINUTE);
}
