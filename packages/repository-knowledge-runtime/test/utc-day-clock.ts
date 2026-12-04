// A test clock that never crosses UTC midnight within a test (CI started two runs at 23:54 UTC,
// and freshness's daily budget reset under them). Within an hour of midnight it runs an hour behind
// the real clock; otherwise it is the real clock. It keeps real elapsed time, so a test's cycles
// stay in order whether they take an explicit time or the fixture's default.
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const shift = DAY - (Date.now() % DAY) < HOUR ? HOUR : 0;

/** Now, on the test clock, in milliseconds. */
export function testNow(): number {
  return Date.now() - shift;
}
