import { expect, it } from "vitest";

import { providerAdmissionHolds } from "../src/foreground-share.js";

it("holds a call only while admission would refuse it, with no interval after the last (ADR-0810)", () => {
  const open = { paused: false, activeCalls: 0 };
  expect(providerAdmissionHolds(open, false)).toBe(false);
  expect(providerAdmissionHolds(open, true)).toBe(false);
  expect(providerAdmissionHolds({ ...open, activeCalls: 1 }, false)).toBe(false);
  expect(providerAdmissionHolds({ ...open, activeCalls: 1 }, true)).toBe(true);
  expect(providerAdmissionHolds({ ...open, activeCalls: 2 }, false)).toBe(true);
  expect(providerAdmissionHolds({ ...open, paused: true }, false)).toBe(true);
});
