// ADR-0888: the requester's call carries what each shown verdict on a commit said of the owner
// rules, read through the call's port.
import {
  assignWork,
  EMPTY_WORK_LEDGER,
  finishWork,
  foldWorkLedger,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { describe, expect, it, vi } from "vitest";

import type { RoomContext } from "../src/room-delivery.js";
import { CallTexts } from "../src/work-call-made.js";
import { LookContexts } from "../src/work-look-contexts.js";
import type { WorkRoomPorts } from "../src/work-room-port-contract.js";
import { TurnWords } from "../src/work-room-words.js";

const GIVEN_AT = "2026-12-22T01:00:00.000Z";
const DONE_AT = "2026-12-22T02:00:00.000Z";
const REVIEW = `pli_${"a".repeat(24)}`;
const WORK = `pli_${"b".repeat(24)}`;
const COMMIT = "c".repeat(40);
const agent = (name: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId: "wsp_room",
});
const noel = agent("noel");
const orin = agent("orin");
const context: RoomContext = {
  workspaceId: "wsp_room",
  projectId: "prj_one",
  repositoryRoot: "/repo",
  provider: "claude",
  agentId: "agt_noel",
  leadAgentId: "agt_noel",
  team: [
    { agentId: "agt_noel", displayName: "Noel", roleName: "Engineer" },
    { agentId: "agt_orin", displayName: "Orin", roleName: "Reviewer" },
  ] as unknown as RoomContext["team"],
  sessions: new Map(),
};

const apply = (ledger: WorkLedger, move: WorkMove, at: string): WorkLedger => {
  if (!move.ok) throw new Error(move.code);
  return foldWorkLedger(
    move.events.map((event) => ({ ...event, occurredAt: at })),
    ledger,
  );
};

/** Orin's result of the review Noel gave out. */
function reviewed(
  verdict: "approve" | "problem" | null,
  commit: string | null,
  before: WorkLedger = EMPTY_WORK_LEDGER,
  parentId: string | null = null,
): WorkLedger {
  const given = apply(
    before,
    assignWork(before, {
      itemId: REVIEW,
      by: noel,
      to: orin,
      parentId,
      title: "Review the parser",
      doneWhen: "a verdict",
      after: [],
      now: GIVEN_AT,
    }),
    GIVEN_AT,
  );
  return apply(
    given,
    finishWork(given, {
      itemId: REVIEW,
      by: orin,
      turnItemId: null,
      result: { commit, branch: null, verdict, messageDigest: null },
      now: DONE_AT,
    }),
    DONE_AT,
  );
}

async function callText(
  ledger: WorkLedger,
  reviewRules?: WorkRoomPorts["reviewRules"],
  itemId = REVIEW,
): Promise<string> {
  const texts = new CallTexts(
    {
      runs: () => false,
      reasons: async () => [],
      lastMessage: async () => null,
      landed: async () => ({ landed: new Map(), misses: new Map() }),
      ...(reviewRules === undefined ? {} : { reviewRules }),
    },
    new TurnWords(),
  );
  const made = await texts.of({
    root: "/repo",
    ledger,
    call: { itemId, agent: noel } as never,
    context,
    opening: null,
    sessions: [],
    contexts: new LookContexts(async () => context),
  });
  if ("writing" in made) throw new Error("still writing");
  return made.text;
}

describe("the owner rules a verdict judged, in the requester's call (ADR-0888)", () => {
  it.each(["approve", "problem"] as const)(
    "says what a %s on a commit recorded",
    async (verdict) => {
      const reads = vi.fn<NonNullable<WorkRoomPorts["reviewRules"]>>(async () => ({
        results: [],
        skipped: 0,
      }));
      const text = await callText(reviewed(verdict, COMMIT), reads);
      expect(text).toContain("Of this verdict, owner rules judged: none recorded");
      expect(reads).toHaveBeenCalledExactlyOnceWith(
        "/repo",
        REVIEW,
        expect.objectContaining({ commit: COMMIT, at: DONE_AT }),
      );
    },
  );

  it("says the rules are unknown where nothing reads them", async () => {
    expect(await callText(reviewed("approve", COMMIT))).toContain(
      "owner rules judged: unknown, this process does not read them",
    );
  });

  it("says it on the review's line when the review is shown with other work", async () => {
    const own = apply(
      EMPTY_WORK_LEDGER,
      assignWork(EMPTY_WORK_LEDGER, {
        itemId: WORK,
        by: noel,
        to: noel,
        parentId: null,
        title: "Write the parser",
        doneWhen: "it is written",
        after: [],
        now: GIVEN_AT,
      }),
      GIVEN_AT,
    );
    const text = await callText(
      reviewed("approve", COMMIT, own, WORK),
      async () => ({ results: [], skipped: 0 }),
      WORK,
    );
    expect(text).toMatch(
      new RegExp(
        `- ${REVIEW} .*Orin approves \\(${COMMIT}\\);.* owner rules judged: none recorded`,
        "u",
      ),
    );
    expect(text).not.toContain("Of this verdict");
  });

  it.each([
    ["a verdict without a commit", "approve", null],
    ["a result without a verdict", null, COMMIT],
  ] as const)("reads and says nothing for %s", async (_, verdict, commit) => {
    const reads = vi.fn<NonNullable<WorkRoomPorts["reviewRules"]>>();
    expect(await callText(reviewed(verdict, commit), reads)).not.toContain("owner rules judged");
    expect(reads).not.toHaveBeenCalled();
  });
});
