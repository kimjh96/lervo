// ADR-0855 section 6: records grouped into checks by check ID, checks into actions, and actions
// counted per agent by how their checks ended.
import { describe, expect, it } from "vitest";

import {
  ACTION_CHECK_PAIR_WINDOW_MS,
  ownerRuleActionChecks,
  type ActionCheckRecord,
} from "../src/owner-rule-action-checks.js";

const day = { from: "2026-12-21T00:00:00.000Z", to: "2026-12-22T00:00:00.000Z" };
const at = (offsetMs: number) =>
  new Date(Date.parse("2026-12-21T10:00:00.000Z") + offsetMs).toISOString();
const agents = new Map([
  ["sha256:juno", "agt_juno"],
  ["sha256:noel", "agt_noel"],
]);
const agentOf = (session: string) => agents.get(session) ?? null;

function record(
  occurredAt: string,
  enforcementPoint: string,
  outcome: ActionCheckRecord["outcome"],
  extra: Partial<ActionCheckRecord> = {},
): ActionCheckRecord {
  return {
    occurredAt,
    sessionDigest: "sha256:juno",
    checkoutDigest: "sha256:checkout",
    action: "commit",
    enforcementPoint,
    outcome,
    failedOpenCause: null,
    lateOutcome: null,
    checkId: null,
    ...extra,
  };
}

const deadline = (occurredAt: string, point: string, checkId: string, late?: "allowed" | "held") =>
  record(occurredAt, point, "failed_open", {
    failedOpenCause: "deadline",
    checkId,
    lateOutcome: late ?? null,
  });

const count = (records: ActionCheckRecord[]) => ownerRuleActionChecks({ records, ...day, agentOf });

describe("ownerRuleActionChecks", () => {
  it("counts the provider hook and Git hook checks of one commit as one action", () => {
    expect(
      count([record(at(0), "provider_hook", "allowed"), deadline(at(90_000), "git_hook", "chk_1")]),
    ).toEqual([
      {
        agentId: "agt_juno",
        actions: 1,
        decidedInTime: 1,
        missed: 0,
        causes: {},
        late: { allowed: 0, held: 0, unidentified: 0 },
        neverFinished: 0,
        decidedAndFailedOpen: 0,
      },
    ]);
  });

  it("counts two commits one call makes as two actions", () => {
    const [row] = count([
      record(at(0), "provider_hook", "allowed"),
      record(at(1_000), "git_hook", "allowed"),
      record(at(2_000), "git_hook", "allowed"),
    ]);
    expect(row).toMatchObject({ actions: 2, decidedInTime: 2, decidedAndFailedOpen: 0 });
  });

  it("counts a check later than the pair window as another action", () => {
    const [row] = count([
      record(at(0), "provider_hook", "allowed"),
      record(at(ACTION_CHECK_PAIR_WINDOW_MS + 1), "git_hook", "allowed"),
    ]);
    expect(row).toMatchObject({ actions: 2 });
  });

  it("counts a missed check by its cause and what it decided late, a held one over an allowed one", () => {
    const [row] = count([
      deadline(at(0), "provider_hook", "chk_1"),
      deadline(at(4_000), "provider_hook", "chk_1", "held"),
      deadline(at(60_000), "git_hook", "chk_2"),
      deadline(at(61_000), "git_hook", "chk_2", "allowed"),
    ]);
    expect(row).toMatchObject({
      actions: 1,
      decidedInTime: 0,
      missed: 1,
      causes: { deadline: 1 },
      late: { allowed: 0, held: 1, unidentified: 0 },
      neverFinished: 0,
    });
  });

  it("counts a late check whose session did not read as unidentified, and one with no late record as never finished", () => {
    const [row] = count([
      deadline(at(0), "provider_hook", "chk_1"),
      record(at(3_000), "provider_hook", "failed_open", {
        failedOpenCause: "session_unreadable",
        checkId: "chk_1",
      }),
      deadline(at(20 * 60_000), "provider_hook", "chk_2"),
    ]);
    expect(row).toMatchObject({
      actions: 2,
      missed: 2,
      causes: { deadline: 2 },
      late: { allowed: 0, held: 0, unidentified: 1 },
      neverFinished: 1,
    });
  });

  it("counts it the same when the late check's record carries the earlier time", () => {
    const unread = (offset: number, checkId: string) =>
      record(at(offset), "git_hook", "failed_open", {
        failedOpenCause: "session_unreadable",
        checkId,
      });
    // chk_2 names no deadline: that action was refused, and nothing finished late.
    const [row] = count([
      unread(0, "chk_1"),
      deadline(at(2_000), "git_hook", "chk_1"),
      unread(20 * 60_000, "chk_2"),
    ]);
    expect(row).toMatchObject({
      actions: 2,
      missed: 2,
      causes: { deadline: 1, session_unreadable: 1 },
      late: { allowed: 0, held: 0, unidentified: 1 },
      neverFinished: 1,
    });
  });

  it("counts a cause from before schema 29 as unknown, never as a deadline", () => {
    const [row] = count([record(at(0), "git_hook", "failed_open")]);
    expect(row).toMatchObject({ missed: 1, causes: { unknown: 1 }, neverFinished: 1 });
  });

  it("names a check recorded both as decided and as failed_open under one check ID", () => {
    const [row] = count([
      record(at(0), "provider_hook", "allowed", { checkId: "chk_1" }),
      deadline(at(1_000), "provider_hook", "chk_1"),
    ]);
    expect(row).toMatchObject({ actions: 1, decidedInTime: 1, decidedAndFailedOpen: 1 });
  });

  // Bora's review of 8bbd29e10 (pli_e5d3d1ee): two actions at one point within the pair window
  // were joined into one that looked decided and failed open, hiding the missed one.
  const merge = { action: "merge" };
  it.each([
    [
      "a missed merge, then a decided one",
      [
        record(at(0), "provider_hook", "failed_open", { ...merge, failedOpenCause: "deadline" }),
        record(at(3 * 60_000), "provider_hook", "allowed", merge),
      ],
    ],
    [
      "a decided merge, then a missed one",
      [
        record(at(0), "provider_hook", "allowed", merge),
        record(at(3 * 60_000), "provider_hook", "failed_open", {
          ...merge,
          failedOpenCause: "deadline",
        }),
      ],
    ],
    [
      "a commit both hooks missed, then one both decided",
      [
        deadline(at(0), "provider_hook", "chk_1"),
        deadline(at(60_000), "git_hook", "chk_2"),
        record(at(3 * 60_000), "provider_hook", "allowed", { checkId: "chk_3" }),
        record(at(4 * 60_000), "git_hook", "allowed", { checkId: "chk_4" }),
      ],
    ],
    [
      "a missed merge, then a decided one past the pair window",
      [
        record(at(0), "provider_hook", "failed_open", { ...merge, failedOpenCause: "deadline" }),
        record(at(ACTION_CHECK_PAIR_WINDOW_MS + 60_000), "provider_hook", "allowed", merge),
      ],
    ],
  ])("counts %s as two actions, one of them missed", (_name, records) => {
    const [row] = count(records);
    expect(row).toMatchObject({
      actions: 2,
      decidedInTime: 1,
      missed: 1,
      causes: { deadline: 1 },
      decidedAndFailedOpen: 0,
    });
  });

  it("keeps sessions and checkouts apart and puts a session no judgment names last", () => {
    expect(
      count([
        record(at(0), "provider_hook", "allowed"),
        record(at(1_000), "git_hook", "allowed", { sessionDigest: "sha256:noel" }),
        record(at(2_000), "git_hook", "allowed", { checkoutDigest: "sha256:other" }),
        record(at(3_000), "git_hook", "failed_open", {
          sessionDigest: "sha256:unknown",
          failedOpenCause: "gate_failed",
        }),
      ]).map((row) => [row.agentId, row.actions]),
    ).toEqual([
      ["agt_juno", 2],
      ["agt_noel", 1],
      [null, 1],
    ]);
  });

  it("counts an action in the day its first check started, with checks after midnight", () => {
    const records = [
      record("2026-12-21T23:58:00.000Z", "provider_hook", "failed_open", {
        failedOpenCause: "gate_failed",
      }),
      record("2026-12-22T00:03:00.000Z", "git_hook", "allowed"),
    ];
    expect(count(records)).toMatchObject([{ actions: 1, decidedInTime: 1, missed: 0 }]);
    expect(
      ownerRuleActionChecks({
        records,
        from: "2026-12-22T00:00:00.000Z",
        to: "2026-12-23T00:00:00.000Z",
        agentOf,
      }),
    ).toEqual([]);
  });
});
