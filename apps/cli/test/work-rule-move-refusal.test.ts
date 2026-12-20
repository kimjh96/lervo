import { sha256, type KnowledgeRuleEnforcement } from "@lervo/repository-knowledge";
import { readReportedRules, type OwnerRulePointResult } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CommandFailure } from "../src/command-error-output.js";
import { hostKnowledgeAuthority } from "../src/knowledge-host-authority.js";
import type { WorkCaller } from "../src/work-caller.js";
import {
  defaultWorkMoveRefusalPorts,
  refuseRuleDeniedMove,
  type WorkMoveRefusalPorts,
} from "../src/work-rule-move-refusal.js";

vi.mock("@lervo/repository-knowledge-runtime", async (original) => {
  const actual = await original<typeof import("@lervo/repository-knowledge-runtime")>();
  return { ...actual, readReportedRules: vi.fn(actual.readReportedRules) };
});

vi.mock("../src/knowledge-host-authority.js", () => ({ hostKnowledgeAuthority: vi.fn() }));
const storeCreated = () =>
  vi.mocked(hostKnowledgeAuthority).mockResolvedValue({ authority: "store", storeCreated: true });

afterEach(() => {
  vi.mocked(readReportedRules).mockReset();
  vi.mocked(hostKnowledgeAuthority).mockReset();
});

const codexOnlyReviews = {
  ruleId: "rule_55bb",
  title: "Codex only reviews",
  scope: { paths: [], roles: [], phases: [], actions: [] },
  enforcement: {
    basedOn: sha256("Codex only reviews"),
    points: [{ point: "work_record", check: "deny codex_implementation" }],
    none: null,
    noMechanism: [],
    by: "owner",
    evidenceRefs: [],
    decidedAt: "2026-12-08T00:00:00.000Z",
  } satisfies KnowledgeRuleEnforcement,
};
/** The conversation the receiver joins, whose provider the ports read. */
const ROOM = { workspaceId: "wsp_room" } as const;
const at = {
  repositoryRoot: "/repo",
  caller: {
    agent: { kind: "agent", agentId: "agt_noel", workspaceId: "wsp_room" },
    session: { provider: "claude", providerSessionId: "session-1" },
  } as unknown as Pick<WorkCaller, "agent" | "session">,
  now: new Date("2026-12-08T01:00:00.000Z"),
};

/** Ports over a registry of one receiver and the given rules, keeping what is recorded. */
function ports(input: {
  provider?: "codex" | "claude" | "any" | null | Error;
  rules?: Awaited<ReturnType<WorkMoveRefusalPorts["rules"]>> | Error;
  record?: Error;
  /** The provider the conversation's lead session runs on; Claude unless given. */
  conversation?: string | null | Error;
}) {
  const recorded: OwnerRulePointResult[] = [];
  const read = { rules: 0 };
  const value: WorkMoveRefusalPorts = {
    provider: async () => {
      const provider = input.provider === undefined ? "codex" : input.provider;
      if (provider instanceof Error) throw provider;
      return provider;
    },
    rules: async () => {
      read.rules += 1;
      const rules = input.rules ?? { rules: [codexOnlyReviews], unreadable: [] };
      if (rules instanceof Error) throw rules;
      return rules;
    },
    record: async (_root, entry) => {
      if (input.record !== undefined) throw input.record;
      recorded.push(entry);
    },
    conversationProvider: async () => {
      const provider = input.conversation === undefined ? "claude" : input.conversation;
      if (provider instanceof Error) throw provider;
      return provider;
    },
  };
  return { value, recorded, read };
}

const NOTHING = { results: [], note: null };

async function failureOf(promise: Promise<unknown>): Promise<CommandFailure> {
  const error = await promise.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(CommandFailure);
  return error as CommandFailure;
}

describe("refusing a move an owner rule's profile denies (ADR-0743, work_record)", () => {
  it("refuses giving Codex work other than a review, names the rule, and records it", async () => {
    const used = ports({});
    const failure = await failureOf(
      refuseRuleDeniedMove(at, "agt_codex", "assign", false, ROOM, used.value),
    );
    expect(failure.code).toBe("work_rule_refused");
    expect(failure.details).toEqual({ ruleId: "rule_55bb" });
    expect(failure.message).toBe(
      "Refused by owner rule rule_55bb (Codex only reviews): it gives work other than a review to an agent whose provider is codex. No work was given (deny codex_implementation). Lervo recorded the refusal as this rule's work_record result.",
    );
    expect(used.recorded).toEqual([
      {
        at: "2026-12-08T01:00:00.000Z",
        ruleId: "rule_55bb",
        point: "work_record",
        outcome: "refused",
        check: "deny codex_implementation",
        provider: "claude",
        sessionDigest: sha256("session-1"),
        agentId: "agt_noel",
      },
    ]);
  });

  it("refuses handing work over the same way", async () => {
    const used = ports({});
    const failure = await failureOf(
      refuseRuleDeniedMove(at, "agt_codex", "hand", false, ROOM, used.value),
    );
    expect(failure.message).toContain("it hands work other than a review");
    expect(used.recorded).toHaveLength(1);
  });

  it("allows a review given to anyone without reading the rules, which no denial checks", async () => {
    for (const [provider, session] of [
      ["codex", ROOM],
      ["any", ROOM],
      ["any", { provider: "codex" }],
    ] as const) {
      const used = ports({ provider });
      await expect(
        refuseRuleDeniedMove(at, "agt_other", "assign", true, session, used.value),
      ).resolves.toEqual(NOTHING);
      expect(used.read.rules).toBe(0);
      expect(used.recorded).toEqual([]);
    }
  });

  it("lets other work given away from Codex pass, keeping the rule whose denial checked it", async () => {
    for (const [provider, session] of [
      ["claude", ROOM],
      ["claude", { provider: "claude" }],
      ["any", { provider: "claude" }],
      ["any", ROOM],
    ] as const) {
      const used = ports({ provider });
      await expect(
        refuseRuleDeniedMove(at, "agt_other", "hand", false, session, used.value),
      ).resolves.toEqual({
        results: [
          {
            at: "2026-12-08T01:00:00.000Z",
            ruleId: "rule_55bb",
            point: "work_record",
            outcome: "kept",
            check: "deny codex_implementation",
            provider: "claude",
            sessionDigest: sha256("session-1"),
            agentId: "agt_noel",
          },
        ],
        note: null,
      });
      expect(used.read.rules).toBe(1);
      // The caller records it once the move is written, never before.
      expect(used.recorded).toEqual([]);
    }
  });

  it("lets a move no denial would refuse pass when the rules cannot be read, and says it is not counted", async () => {
    for (const rules of [new Error("store unreadable"), { rules: [], unreadable: ["rule_x"] }]) {
      const used = ports({ provider: "claude", rules });
      await expect(
        refuseRuleDeniedMove(at, "agt_claude", "assign", false, ROOM, used.value),
      ).resolves.toEqual({
        results: [],
        note: "Lervo could not read the owner rules, so no rule's work_record point counts this move as kept.",
      });
      expect(used.recorded).toEqual([]);
    }
  });

  it("refuses other work to any receiver that joins a conversation whose lead runs on Codex", async () => {
    for (const [provider, move] of [
      ["claude", "assign"],
      ["any", "hand"],
    ] as const) {
      const used = ports({ provider, conversation: "codex" });
      const failure = await failureOf(
        refuseRuleDeniedMove(at, "agt_other", move, false, ROOM, used.value),
      );
      expect(failure.details).toEqual({ ruleId: "rule_55bb" });
      expect(failure.message).toContain(
        "work other than a review in a conversation that runs on codex",
      );
      expect(used.recorded).toHaveLength(1);
    }
    // A review there passes, and reads no rule.
    const review = ports({ provider: "claude", conversation: "codex" });
    await expect(
      refuseRuleDeniedMove(at, "agt_other", "assign", true, ROOM, review.value),
    ).resolves.toEqual(NOTHING);
    expect(review.read.rules).toBe(0);
  });

  it("refuses other work when the conversation's provider cannot be read, and says so", async () => {
    for (const conversation of [null, new Error("launch records unreadable")]) {
      const used = ports({ provider: "claude", conversation });
      const failure = await failureOf(
        refuseRuleDeniedMove(at, "agt_claude", "assign", false, ROOM, used.value),
      );
      expect(failure.message).toContain(
        "Lervo could not read the provider of the conversation the work goes to, so it cannot tell it gives work other than a review away from Codex",
      );
      expect(used.recorded).toHaveLength(1);
    }
  });

  it("refuses other work in a conversation that runs on Codex, even to a Claude agent", async () => {
    const used = ports({ provider: "claude" });
    const failure = await failureOf(
      refuseRuleDeniedMove(at, "agt_claude", "assign", false, { provider: "codex" }, used.value),
    );
    expect(failure.message).toContain(
      "it gives work other than a review in a conversation that runs on codex",
    );
    expect(used.recorded).toHaveLength(1);
  });

  it("allows giving Codex work when no rule in force names the denial", async () => {
    const used = ports({
      rules: {
        rules: [
          { ...codexOnlyReviews, enforcement: { points: [{ point: "tool_call", check: "" }] } },
        ],
        unreadable: [],
      },
    });
    await expect(
      refuseRuleDeniedMove(at, "agt_codex", "assign", false, ROOM, used.value),
    ).resolves.toEqual(NOTHING);
    expect(used.read.rules).toBe(1);
    expect(used.recorded).toEqual([]);
  });

  it("refuses a receiver it could not read, and says so", async () => {
    const used = ports({ provider: new Error("registry unreadable") });
    const failure = await failureOf(
      refuseRuleDeniedMove(at, "agt_codex", "assign", false, ROOM, used.value),
    );
    expect(failure.message).toContain(
      "Lervo could not read the receiver's provider, so it cannot tell it gives work other than a review to Codex",
    );
    expect(used.recorded).toHaveLength(1);
  });

  it("refuses a move it cannot check when the rules or one of them cannot be read", async () => {
    const none = await failureOf(
      refuseRuleDeniedMove(
        at,
        "agt_codex",
        "assign",
        false,
        ROOM,
        ports({ rules: new Error("x") }).value,
      ),
    );
    expect(none.message).toBe(
      "Lervo could not read the owner rules, so it cannot tell that no rule refuses giving this work; no work was given.",
    );
    expect(none.details).toEqual({});
    const one = ports({ rules: { rules: [], unreadable: ["rule_broken"] } });
    const failure = await failureOf(
      refuseRuleDeniedMove(at, "agt_codex", "assign", false, ROOM, one.value),
    );
    expect(failure.message).toBe(
      "Lervo could not read owner rule rule_broken, so it cannot tell that no rule refuses giving this work; no work was given.",
    );
    expect(one.recorded).toEqual([]);
  });

  it("refuses the move all the same when the refusal cannot be recorded", async () => {
    const failure = await failureOf(
      refuseRuleDeniedMove(
        at,
        "agt_codex",
        "assign",
        false,
        ROOM,
        ports({ record: new Error("disk full") }).value,
      ),
    );
    expect(failure.message).toContain(
      "Lervo could not record the refusal; the move was refused all the same.",
    );
  });

  it("reads only rules in force: a superseded or retired rule refuses nothing", async () => {
    storeCreated();
    vi.mocked(readReportedRules).mockResolvedValue({
      rules: [
        { ...codexOnlyReviews, ruleId: "rule_old", state: "superseded" },
        { ...codexOnlyReviews, ruleId: "rule_gone", state: "retired" },
      ],
      unreadable: [],
    });
    const used = {
      ...defaultWorkMoveRefusalPorts,
      provider: async () => "codex" as const,
      conversationProvider: async () => "claude",
    };
    await expect(
      refuseRuleDeniedMove(at, "agt_codex", "assign", false, ROOM, used),
    ).resolves.toEqual(NOTHING);
    vi.mocked(readReportedRules).mockResolvedValue({
      rules: [{ ...codexOnlyReviews, state: "active" }],
      unreadable: [],
    });
    const recorded: OwnerRulePointResult[] = [];
    const failure = await failureOf(
      refuseRuleDeniedMove(at, "agt_codex", "assign", false, ROOM, {
        ...used,
        record: async (_root, entry) => void recorded.push(entry),
      }),
    );
    expect(failure.details).toEqual({ ruleId: "rule_55bb" });
    expect(recorded).toHaveLength(1);
  });

  it("finds no rule where this host never created the store, which alone holds profiles", async () => {
    vi.mocked(hostKnowledgeAuthority).mockResolvedValue({
      authority: "repository",
      storeCreated: false,
    });
    const used = {
      ...defaultWorkMoveRefusalPorts,
      provider: async () => "codex" as const,
      conversationProvider: async () => "claude",
    };
    await expect(
      refuseRuleDeniedMove(at, "agt_codex", "assign", false, ROOM, used),
    ).resolves.toEqual(NOTHING);
    expect(readReportedRules).not.toHaveBeenCalled();
  });

  it("refuses when it cannot tell whether this host created the store", async () => {
    vi.mocked(hostKnowledgeAuthority).mockRejectedValue(new Error("store ledger unreadable"));
    const used = {
      ...defaultWorkMoveRefusalPorts,
      provider: async () => "codex" as const,
      conversationProvider: async () => "claude",
    };
    const failure = await failureOf(
      refuseRuleDeniedMove(at, "agt_codex", "assign", false, ROOM, used),
    );
    expect(failure.message).toBe(
      "Lervo could not read the owner rules, so it cannot tell that no rule refuses giving this work; no work was given.",
    );
    expect(readReportedRules).not.toHaveBeenCalled();
  });
});
