import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { slowJudgmentLine } from "../src/slow-judgment-line.js";
import { slowProjectionLine } from "../src/slow-projection-line.js";
import {
  SLOW_REQUEST_MILLISECONDS,
  slowRequestWatch,
  type SlowRequest,
} from "../src/slow-request-watch.js";

const MINUTE = 60_000;
let lines: [minute: number, slow: SlowRequest][];
let startedAt: number;
beforeEach(() => {
  vi.useFakeTimers();
  lines = [];
  startedAt = Date.now();
});
afterEach(() => vi.useRealTimers());
const watch = () =>
  slowRequestWatch((slow) => lines.push([(Date.now() - startedAt) / MINUTE, slow]), Date.now);

it("reports the refresh that never ends once past the limit, and again when the wait doubled", () => {
  const { asked } = watch();
  asked(1, "/a");
  vi.advanceTimersByTime(4 * MINUTE);
  asked(2, "/b");
  vi.advanceTimersByTime(SLOW_REQUEST_MILLISECONDS - 4 * MINUTE - 1);
  expect(lines).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(lines).toEqual([
    [
      10,
      {
        root: "/a",
        heldMilliseconds: 10 * MINUTE,
        waiting: 1,
        askedMilliseconds: 10 * MINUTE,
      },
    ],
  ]);
  vi.advanceTimersByTime(90 * MINUTE);
  expect(lines.map(([minute]) => minute)).toEqual([10, 20, 40, 80]);
});

it("reports a line that moves, but too slowly, once in each limit", () => {
  const { asked, answered } = watch();
  for (const id of [1, 2, 3, 4, 5]) asked(id, `/${id}`);
  for (const id of [1, 2, 3, 4, 5]) {
    vi.advanceTimersByTime(6 * MINUTE);
    answered(id);
  }
  // Each held the process for no more than six minutes, and still the last one waited for thirty.
  expect(
    lines.map(([minute, slow]) => [
      minute,
      slow.root,
      slow.heldMilliseconds / MINUTE,
      slow.askedMilliseconds / MINUTE,
      slow.waiting,
    ]),
  ).toEqual([
    [10, "/2", 4, 10, 3],
    [20, "/4", 2, 20, 1],
    [30, "/5", 6, 30, 0],
  ]);
  vi.advanceTimersByTime(60 * MINUTE);
  expect(lines).toHaveLength(3);
});

it("says nothing of refreshes that end in time or whose process is gone", () => {
  const { asked, answered, cleared } = watch();
  for (let id = 1; id < 20; id += 1) {
    asked(id, "/a");
    vi.advanceTimersByTime(9 * MINUTE);
    answered(id);
  }
  asked(20, "/a");
  cleared();
  vi.advanceTimersByTime(60 * MINUTE);
  expect(lines).toEqual([]);
});

it("writes one line that names the repository, both times, and what waits", () => {
  expect(
    slowProjectionLine(
      {
        root: "/repos/a\nb",
        heldMilliseconds: 12.4 * MINUTE,
        waiting: 3,
        askedMilliseconds: 22 * MINUTE,
      },
      { at: "2026-12-29T00:00:00.000Z", pid: 7, cliVersion: "1.2.3" },
      { loadAverage: 40, cycles: { running: 1, waiting: 6 } },
    ),
  ).toBe(
    "2026-12-29T00:00:00.000Z pid 7 lervo 1.2.3 Repository health refreshes are slow: health_refresh_slow (the one in /repos/a b has run for 12 min and was asked for 22 min ago; 3 more wait behind it) [load 40, cycles running 1, waiting 6]\n",
  );
});

it.each([
  [2, "; 2 more requests wait"],
  [0, ""],
])("writes one line for a pass without an answer, with %i more waiting", (waiting, more) => {
  expect(
    slowJudgmentLine(
      {
        root: "/repos/a\nb",
        heldMilliseconds: 12 * MINUTE,
        waiting,
        askedMilliseconds: 22.4 * MINUTE,
      },
      { at: "2026-12-29T00:00:00.000Z", pid: 7, cliVersion: "1.2.3" },
      { loadAverage: 40, cycles: { running: 1, waiting: 6 } },
    ),
  ).toBe(
    `2026-12-29T00:00:00.000Z pid 7 lervo 1.2.3 resident_judgment_slow: The process that checks lessons and decisions was asked about /repos/a b 22 min ago and has not answered${more}. The checks go on when it answers; a restart of the knowledge resident starts a new process. [load 40, cycles running 1, waiting 6]\n`,
  );
});
