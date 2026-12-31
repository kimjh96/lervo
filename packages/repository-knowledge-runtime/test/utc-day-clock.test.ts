import { readdir, readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";

import { fixture } from "./fixture.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// A test that takes one time from the real clock and another from `testNow()` runs on two clocks:
// in the last UTC hour they are an hour apart, and a day's freshness budget resets between them.
it("keeps every test that uses the test clock off the real clock", async () => {
  const directory = fileURLToPath(new URL(".", import.meta.url));
  const files = (await readdir(directory)).filter((name) => /\.ts$/u.test(name));
  const users: string[] = [];
  const offenders: string[] = [];
  for (const name of files) {
    const text = await readFile(`${directory}${name}`, "utf8");
    if (!/from "\.\/utc-day-clock\.js"/u.test(text)) continue;
    users.push(name);
    text.split("\n").forEach((line, at) => {
      if (/Date\.now\(\)|new Date\(\)/u.test(line)) offenders.push(`${name}:${at + 1}`);
    });
  }
  expect(users).toContain("freshness-fixture.ts");
  expect(offenders).toEqual([]);
});

it.each(["12:00:00", "21:59:59", "22:00:01", "22:58:30", "23:58:30"])(
  "keeps its farthest look ahead on the day a test file starts at %s, after a run of 25 minutes",
  async (time) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`2026-12-25T${time}Z`) });
    vi.resetModules();
    try {
      const clock = await import("./utc-day-clock.js");
      const day = new Date(clock.testNow()).toISOString().slice(0, 10);
      vi.setSystemTime(Date.now() + 25 * MINUTE);
      const farthest = clock.minutesAhead(clock.SAME_DAY_MINUTES_AHEAD);
      expect(farthest.toISOString().slice(0, 10)).toBe(day);
      expect(() => clock.minutesAhead(clock.SAME_DAY_MINUTES_AHEAD + 1)).toThrow(RangeError);
    } finally {
      vi.useRealTimers();
    }
  },
);

// A freshness test runs a cycle on the next UTC day, up to a day and its look ahead from now.
it("gives the fixture a delegation that outlasts a look into the next UTC day", async () => {
  const { SAME_DAY_MINUTES_AHEAD } = await import("./utc-day-clock.js");
  const { delegation, directory, storage } = await fixture(true);
  try {
    const farthest = Date.now() + DAY + SAME_DAY_MINUTES_AHEAD * MINUTE;
    expect(Date.parse(delegation!.expiresAt)).toBeGreaterThan(farthest);
  } finally {
    await storage.close();
    await rm(directory, { recursive: true, force: true });
  }
});
