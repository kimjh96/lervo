import {
  EMPTY_WORK_LEDGER,
  askWork,
  assignWork,
  foldWorkLedger,
  nameNext,
  returnWork,
  sha256,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import {
  NEXT_STEPS_MESSAGE,
  nextStepsAtStop,
  uncheckedNextStepsMessage,
  unreachedNextStepsMessage,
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
  it("asks for no repeat of the message the conversation already shows (pli_f04ac257)", () => {
    for (const reason of [
      NEXT_STEPS_MESSAGE,
      unreachedNextStepsMessage([{ itemId: "pli_1", agentId: "agt_haru" }]),
      uncheckedNextStepsMessage("next_steps_deadline"),
    ]) {
      expect(reason).not.toMatch(/same message|end again/u);
    }
  });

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

describe("a step named by work another agent holds needs a change that reached it (pli_42fc216b)", () => {
  const self = {
    kind: "agent" as const,
    agentId: agent.agentId,
    workspaceId: agent.conversationId,
  };
  const holder = {
    kind: "agent" as const,
    agentId: `agt_${"c".repeat(24)}`,
    workspaceId: agent.conversationId,
  };
  const itemId = `pli_${"d".repeat(24)}`;
  const at = (move: WorkMove, ledger: WorkLedger, occurredAt: string) => {
    if (!move.ok) throw new Error(move.code);
    return foldWorkLedger(
      move.events.map(({ type, payload }) => ({
        type,
        payload: { ...payload, occurredAt },
      })) as never,
      ledger,
    );
  };
  // Work the session's agent gave the holder in an earlier turn, as pli_3cbb8943 stood at 12:44Z.
  const given = at(
    assignWork(EMPTY_WORK_LEDGER, {
      itemId,
      by: self,
      to: holder,
      parentId: null,
      title: "earlier work",
      doneWhen: "it is finished",
      after: [],
      now: "2026-12-06T11:16:48.824Z",
    }),
    EMPTY_WORK_LEDGER,
    "2026-12-06T11:16:48.824Z",
  );
  const naming = (ledger: WorkLedger) =>
    at(
      nameNext(ledger, {
        agent: self,
        next: [itemId],
        itemId: null,
        providerSessionDigest: digest,
      }),
      ledger,
      "2026-12-06T12:45:00.288Z",
    );

  it("holds the turn when the named record stood as it was, and names the record and its holder", async () => {
    expect(await nextStepsAtStop(input("2026-12-06T12:44:56.626Z"), ports(naming(given)))).toBe(
      unreachedNextStepsMessage([{ itemId, agentId: holder.agentId }]),
    );
  });

  it("lets the turn end when its change handed the named record back to the holder", async () => {
    // The holder asked before the turn; the turn's answer is the change that reaches it.
    const asked = at(
      askWork(given, { itemId, by: holder, to: self }),
      given,
      "2026-12-06T12:00:00.000Z",
    );
    const answered = at(
      returnWork(asked, { itemId, by: self, commit: null }),
      asked,
      "2026-12-06T12:45:00.000Z",
    );
    expect(
      await nextStepsAtStop(input("2026-12-06T12:44:56.626Z"), ports(naming(answered))),
    ).toBeNull();
  });
});
