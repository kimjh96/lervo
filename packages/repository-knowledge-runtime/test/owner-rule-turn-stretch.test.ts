import { describe, expect, it } from "vitest";

import type { TurnJudgmentEntry } from "../src/owner-rule-turn-judgments.js";
import { withUnjudgedStretch } from "../src/owner-rule-turn-stretch.js";

const path = "/sessions/one.jsonl";
const entry = (
  turnKey: string,
  range: [number, number] | null,
  overrides: Partial<TurnJudgmentEntry> = {},
): TurnJudgmentEntry => ({
  turnKey,
  at: "2026-12-25T05:14:41.373Z",
  updatedAt: "2026-12-25T05:14:41.373Z",
  agentId: "agt_juno",
  sessionDigest: "sha256:session",
  turnDigest: `sha256:${turnKey}`,
  provider: "claude",
  judge: null,
  status: "judged",
  rules: [],
  violations: [],
  transcript: range === null ? null : { path, start: range[0], end: range[1] },
  ...overrides,
});
const start = (own: TurnJudgmentEntry, recorded: TurnJudgmentEntry[]) =>
  withUnjudgedStretch(own, recorded).transcript?.start;

describe("the stretch a new turn judgment owns (pli_8adf0486)", () => {
  // The two judgments of 2026-12-25 03:32Z and 05:14Z, which both started at 255518237.
  const first = entry("first", [255518237, 255586693]);
  const second = entry("second", [255518237, 273007000]);

  it("starts after what the session's earlier turns read, words after a hold included", () => {
    expect(start(second, [first])).toBe(255586693);
    const held = entry("first", [255518237, 255586693], {
      afterHold: {
        status: "judged",
        violations: [],
        transcript: { path, start: 255586693, end: 255600000 },
      },
    });
    expect(start(second, [held])).toBe(255600000);
    // An unchecked turn keeps its stretch: the resident judges it.
    expect(start(second, [{ ...first, status: "unchecked", reason: "budget" }])).toBe(255586693);
  });

  it("keeps its own start when no other turn of the session read into it", () => {
    const others = [
      entry("second", [255518237, 255586693]),
      entry("other-session", [0, 260000000], { sessionDigest: "sha256:other" }),
      entry("other-file", null, {
        transcript: { path: "/sessions/two.jsonl", start: 0, end: 260000000 },
      }),
      entry("earlier", [0, 200]),
      entry("unread", null),
      // Longer than the file is now: that transcript was replaced.
      entry("replaced", [0, 300000000]),
    ];
    expect(withUnjudgedStretch(second, others)).toBe(second);
    const unread = entry("none", null);
    expect(withUnjudgedStretch(unread, [first])).toBe(unread);
  });
});
