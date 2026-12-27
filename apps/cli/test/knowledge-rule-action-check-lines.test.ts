// ADR-0855 section 6: the day report's consequential action lines, per agent and cause, and the
// reports that hold no count say why instead of showing a day without actions.
import { describe, expect, it } from "vitest";

import { actionCheckLines } from "../src/knowledge-rule-action-check-lines.js";

const row = {
  actions: 3,
  decidedInTime: 1,
  missed: 2,
  causes: { lervo_missing: 1, deadline: 1 },
  late: { allowed: 0, held: 1, unidentified: 0 },
  neverFinished: 1,
  decidedAndFailedOpen: 0,
};

describe("actionCheckLines", () => {
  it("shows each agent's actions, the ones no check finished in time by cause, and what finished late", () => {
    expect(
      actionCheckLines({
        status: "read",
        afterSeq: 40,
        throughSeq: 52,
        agents: [
          { agentId: "agt_juno", ...row },
          {
            agentId: null,
            ...row,
            actions: 1,
            decidedInTime: 1,
            missed: 0,
            causes: {},
            late: { allowed: 0, held: 0, unidentified: 0 },
            neverFinished: 0,
            decidedAndFailedOpen: 1,
          },
        ],
      }),
    ).toEqual([
      "Consequential actions (ADR-0855), by agent (events 41 to 52):",
      "  agt_juno · 3 actions · 1 decided in time · 2 not decided in time · by cause: deadline 1, lervo_missing 1 · finished late: allowed 0, held 1, session unreadable 0 · never finished 1",
      "  no agent known · 1 actions · 1 decided in time · 0 not decided in time · decided and failed_open at one point 1",
    ]);
  });

  it("does not say that a refused claim ran", () => {
    const [, line] = actionCheckLines({
      status: "read",
      afterSeq: 0,
      throughSeq: 2,
      agents: [
        {
          agentId: null,
          ...row,
          actions: 2,
          decidedInTime: 0,
          causes: { session_unreadable: 2 },
          late: { allowed: 0, held: 0, unidentified: 0 },
          neverFinished: 2,
        },
      ],
    });
    expect(line).toBe(
      "  no agent known · 2 actions · 0 decided in time · 2 not decided in time · by cause: session_unreadable 2 · finished late: allowed 0, held 0, session unreadable 0 · never finished 2",
    );
  });

  it("says when the report holds no count, when the store did not read, and when nothing was checked", () => {
    expect(actionCheckLines(undefined)).toEqual([
      "Consequential actions (ADR-0855): not recorded when this report was written.",
    ]);
    expect(actionCheckLines({ status: "unreadable", reason: "SQLITE_CANTOPEN" })).toEqual([
      "Consequential actions (ADR-0855) could not be read from the knowledge store: SQLITE_CANTOPEN.",
    ]);
    expect(actionCheckLines({ status: "read", afterSeq: 0, throughSeq: null, agents: [] })).toEqual(
      ["Consequential actions (ADR-0855): none checked on the day (no record after event 0)."],
    );
  });
});
