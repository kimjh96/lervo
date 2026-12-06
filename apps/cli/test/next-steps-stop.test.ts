import { EMPTY_WORK_LEDGER, foldWorkLedger, sha256 } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import {
  NEXT_STEPS_MESSAGE,
  nextStepsAtStop,
  uncheckedNextStepsMessage,
} from "../src/next-steps-stop.js";

const sessionId = "0f8a2c1e-9b7d-4e3f-8a6b-5c4d3e2f1a0b";
const digest = sha256(`claude\0${sessionId}`);
const agent = { agentId: `agt_${"a".repeat(24)}`, conversationId: `wsp_${"b".repeat(24)}` };
const named = (at: string) =>
  foldWorkLedger([
    {
      type: "plan.work.next",
      payload: {
        agentId: agent.agentId,
        workspaceId: agent.conversationId,
        next: [],
        itemId: null,
        providerSessionDigest: digest,
        occurredAt: at,
      },
    },
  ]);
const input = (since: string | null) => ({
  root: "/repo",
  provider: "claude" as const,
  providerSessionId: sessionId,
  since,
  deadline: performance.now() + 3_000,
});
const ports = (ledger = EMPTY_WORK_LEDGER, found: "agent" | "none" | "unreadable" = "agent") => ({
  sessionAgent: async () =>
    found === "agent" ? { status: "agent" as const, agent } : { status: found },
  ledger: async () => ledger,
});

describe("a turn that names no next step is held once (pli_a0cabb24)", () => {
  it("holds a conversation agent's turn that named none since it began, whatever its words", async () => {
    expect(await nextStepsAtStop(input("2026-12-06T06:00:00.000Z"), ports())).toBe(
      NEXT_STEPS_MESSAGE,
    );
    // Named before this turn began: that was an earlier turn's.
    expect(
      await nextStepsAtStop(
        input("2026-12-06T06:00:00.000Z"),
        ports(named("2026-12-06T05:59:59.000Z")),
      ),
    ).toBe(NEXT_STEPS_MESSAGE);
  });

  it("lets a turn end once it named its steps, or `none`, by a move or by `lervo work next`", async () => {
    expect(
      await nextStepsAtStop(
        input("2026-12-06T06:00:00.000Z"),
        ports(named("2026-12-06T06:00:05.000Z")),
      ),
    ).toBeNull();
  });

  it("asks no session outside a conversation, and no turn whose start was not recorded", async () => {
    expect(
      await nextStepsAtStop(input("2026-12-06T06:00:00.000Z"), ports(undefined, "none")),
    ).toBeNull();
    expect(await nextStepsAtStop(input(null), ports())).toBeNull();
  });

  it("asks nothing before work records are written, since no step can be named then", async () => {
    expect(
      await nextStepsAtStop(input("2026-12-06T06:00:00.000Z"), {
        sessionAgent: async () => ({ status: "agent" as const, agent }),
        ledger: async () => null,
      }),
    ).toBeNull();
  });

  it("says when it could not check, never passing as checked", async () => {
    expect(
      await nextStepsAtStop(input("2026-12-06T06:00:00.000Z"), ports(undefined, "unreadable")),
    ).toBe(uncheckedNextStepsMessage("session_agent_unreadable"));
    expect(
      await nextStepsAtStop(input("2026-12-06T06:00:00.000Z"), {
        sessionAgent: async () => ({ status: "agent" as const, agent }),
        ledger: async () => {
          throw new Error("store locked");
        },
      }),
    ).toBe(uncheckedNextStepsMessage("next_steps_unreadable"));
  });
});
