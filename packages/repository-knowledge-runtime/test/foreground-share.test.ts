import { expect, it } from "vitest";

import {
  FOREGROUND_SHARE_INTERVAL_MS,
  foregroundShareNextAt,
  providerAdmissionHolds,
} from "../src/foreground-share.js";

const now = Date.parse("2026-11-29T09:00:00.000Z");

it("opens the share once an interval has passed since the latest grant", () => {
  expect(foregroundShareNextAt(null, now)).toBeNull();
  expect(foregroundShareNextAt(now - FOREGROUND_SHARE_INTERVAL_MS, now)).toBeNull();
  expect(foregroundShareNextAt(now - 60_000, now)).toBe(
    now - 60_000 + FOREGROUND_SHARE_INTERVAL_MS,
  );
});

it("ignores a grant dated beyond one interval ahead, so a clock step back cannot starve it", () => {
  expect(foregroundShareNextAt(now + 60_000, now)).toBe(
    now + 60_000 + FOREGROUND_SHARE_INTERVAL_MS,
  );
  expect(foregroundShareNextAt(now + FOREGROUND_SHARE_INTERVAL_MS + 1, now)).toBeNull();
});

it("holds a call only when admission would refuse it", () => {
  const open = { paused: false, activeCalls: 0, foregroundShareNextAt: null };
  const spent = { ...open, foregroundShareNextAt: new Date(now).toISOString() };
  expect(providerAdmissionHolds(open, false)).toBe(false);
  expect(providerAdmissionHolds(open, true)).toBe(false);
  expect(providerAdmissionHolds(spent, false)).toBe(false);
  expect(providerAdmissionHolds(spent, true)).toBe(true);
  expect(providerAdmissionHolds({ ...open, activeCalls: 1 }, false)).toBe(false);
  expect(providerAdmissionHolds({ ...open, activeCalls: 1 }, true)).toBe(true);
  expect(providerAdmissionHolds({ ...open, activeCalls: 2 }, false)).toBe(true);
  expect(providerAdmissionHolds({ ...open, paused: true }, false)).toBe(true);
});
