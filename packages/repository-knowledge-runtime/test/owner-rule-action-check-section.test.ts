// ADR-0855 section 6: where a day's scan starts, which agent each session's actions count under,
// and a store that cannot be read reported with its code instead of as a day with no actions.
import { describe, expect, it, vi } from "vitest";

import type { ActionCheckScan } from "../src/owner-rule-action-check-reads.js";
import {
  ownerRuleActionCheckSection,
  type EarlierActionCheckReport,
  type OwnerRuleActionCheckSection,
} from "../src/owner-rule-action-check-section.js";
import type { TurnJudgmentEntry } from "../src/owner-rule-turn-judgments.js";

const day = "2026-12-21";

const entry = (agentId: string | null, sessionDigest: string) =>
  ({ agentId, sessionDigest }) as TurnJudgmentEntry;

const earlier =
  (reports: Record<string, EarlierActionCheckReport | Error>) => async (name: string) => {
    const report = reports[name];
    if (report instanceof Error) throw report;
    return report ?? null;
  };

const read = (throughSeq: number | null): OwnerRuleActionCheckSection => ({
  status: "read",
  afterSeq: 0,
  throughSeq,
  agents: [],
});

const empty = vi.fn(async (window: { afterSeq: number }): Promise<ActionCheckScan> => ({
  records: [],
  afterSeq: window.afterSeq,
  throughSeq: null,
}));

describe("ownerRuleActionCheckSection", () => {
  it("starts after the newest record an earlier report's scan saw before the window began", async () => {
    const scan = vi.fn(empty);
    const section = await ownerRuleActionCheckSection({
      day,
      entries: [],
      earlierReport: earlier({
        // Read after the window began: a record of the window may be older than its scan.
        "2026-12-20": { readAt: "2026-12-21T00:05:00.000Z", actionChecks: read(99) },
        // Read inside the margin before the window.
        "2026-12-19": { readAt: "2026-12-20T23:45:00.000Z", actionChecks: read(70) },
        "2026-12-18": { readAt: "2026-12-19T00:30:00.000Z", actionChecks: read(40) },
        "2026-12-17": { readAt: "2026-12-18T00:30:00.000Z", actionChecks: read(30) },
        "2026-12-16": new Error("The rule report for 2026-12-16 is not one Lervo wrote."),
        "2026-12-15": { readAt: "2026-12-16T00:30:00.000Z" },
      }),
      scan,
    });
    expect(scan).toHaveBeenCalledWith({
      from: "2026-12-20T23:50:00.000Z",
      to: "2026-12-22T00:10:00.000Z",
      afterSeq: 40,
    });
    expect(section).toEqual({ status: "read", afterSeq: 40, throughSeq: null, agents: [] });
  });

  it("reads the store from its start when no earlier report names a scan", async () => {
    const scan = vi.fn(empty);
    await ownerRuleActionCheckSection({ day, entries: [], earlierReport: earlier({}), scan });
    expect(scan).toHaveBeenCalledWith(expect.objectContaining({ afterSeq: 0 }));
  });

  it("counts each session's actions under the agent its turn judgments name", async () => {
    const section = await ownerRuleActionCheckSection({
      day,
      entries: [entry("agt_juno", "sha256:juno"), entry(null, "sha256:unnamed")],
      earlierReport: earlier({}),
      scan: async () => ({
        records: ["sha256:juno", "sha256:unnamed"].map((sessionDigest) => ({
          occurredAt: "2026-12-21T10:00:00.000Z",
          sessionDigest,
          checkoutDigest: "sha256:checkout",
          action: "push",
          enforcementPoint: "git_hook",
          outcome: "allowed" as const,
          failedOpenCause: null,
          lateOutcome: null,
          checkId: null,
        })),
        afterSeq: 0,
        throughSeq: 2,
      }),
    });
    expect(section.status === "read" && section.agents.map((row) => row.agentId)).toEqual([
      "agt_juno",
      null,
    ]);
  });

  it("reports a store it cannot read by its code, never by a message that may hold a path", async () => {
    const section = await ownerRuleActionCheckSection({
      day,
      entries: [],
      earlierReport: earlier({}),
      scan: async () => {
        throw Object.assign(new Error("cannot open /Users/someone/.lervo/store"), {
          code: "SQLITE_CANTOPEN",
        });
      },
    });
    expect(section).toEqual({ status: "unreadable", reason: "SQLITE_CANTOPEN" });
  });
});
