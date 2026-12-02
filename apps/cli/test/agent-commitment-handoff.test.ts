import { agentMemoryItemId, type AgentMemoryEntry } from "@lervo/repository-knowledge";
import * as runtime from "@lervo/repository-knowledge-runtime";
import { describe, expect, it, vi } from "vitest";

import {
  caller,
  memory,
  repository,
  run,
  useCommitmentFixture,
} from "./agent-commitment-fixture.js";

/** Before a hand-off decision is written, the receiver changes its commitment: a race. */
const race = vi.hoisted(() => ({ active: false }));

vi.mock("@lervo/repository-knowledge-runtime", async (original) => {
  const actual = await original<typeof runtime>();
  return {
    ...actual,
    recordAgentMemory: async (
      storage: Parameters<typeof actual.recordAgentMemory>[0],
      input: Parameters<typeof actual.recordAgentMemory>[1],
    ) => {
      if (race.active && input.handoff !== undefined) {
        const { entries } = await actual.readAgentMemory(storage, input.handoff.receiverId);
        const received = entries.find((stored) => stored.entry.subject === input.entry.subject);
        const changed: AgentMemoryEntry = {
          ...received!.entry,
          text: "The receiver's changed plan.",
          recordedAt: new Date(Date.now() + 1000).toISOString(),
        };
        await actual.recordAgentMemory(storage, {
          entry: changed,
          checkEvidence: input.checkEvidence,
        });
      }
      return actual.recordAgentMemory(storage, input);
    },
  };
});

useCommitmentFixture();

describe("a hand-off whose receiver changed between its two writes (ADR-0696)", () => {
  it("fails naming the item, and leaves the giver's commitment open", async () => {
    const { root, juno, orin } = await repository();
    await run(root, ["add", "--subject", "work/a", "--closes-on", "tag:v0.1.0"], caller(juno));
    race.active = true;
    try {
      const itemId = agentMemoryItemId(juno, "work/a");
      const handed = await run(root, ["hand", "work/a", "--to", orin], caller(juno));
      expect(handed).toMatchObject({
        code: 1,
        output: { error: { code: "agent_memory_handoff_unmatched", itemId } },
      });
      expect(JSON.stringify(handed.output)).toContain(`${itemId} was not handed to ${orin}`);
    } finally {
      race.active = false;
    }
    // The store's guard kept the giver's commitment: it never ends with no one holding it.
    expect(await memory(root, juno)).toMatchObject([{ kind: "commitment" }]);
  });
});
