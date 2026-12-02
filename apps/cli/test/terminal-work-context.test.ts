import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  askWork,
  assignWork,
  OWNER,
  ownerWrote,
  type WorkAgent,
} from "@lervo/repository-knowledge";
import { capturePlanItem, moveWork } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { prepareTerminalPromptContext } from "../src/terminal-prompt-context.js";
import { terminalWorkContextLines } from "../src/terminal-work-context.js";
import { CONVERSATION, repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

async function opened<T>(root: string, read: (storage: ProjectStorage) => T): Promise<T> {
  const storage = await openProjectStorage(root);
  try {
    return read(storage);
  } finally {
    await storage.close();
  }
}

/** Open plan items with no worker, as the hundreds that stand today. */
function backlog(storage: ProjectStorage): void {
  for (const title of ["Fix the parser", "Look at the logs"])
    capturePlanItem(storage, {
      parentId: null,
      kind: "plan",
      title,
      source: {
        origin: "agent_command",
        provider: null,
        sessionDigest: null,
        transcriptOffset: null,
      },
    });
}

const session = (agentId: string, conversationId: string | null = CONVERSATION) => ({
  agentId,
  conversationId,
});

function wrote(storage: ProjectStorage, agentId: string, index: number): void {
  const agent: WorkAgent = {
    kind: "agent",
    agentId,
    workspaceId: `wsp_${index.toString(16).padStart(24, "0")}`,
  };
  const now = new Date().toISOString();
  moveWork(
    storage,
    (ledger) =>
      ownerWrote(ledger, {
        agent: index === 0 ? { ...agent, workspaceId: CONVERSATION } : agent,
        itemId: `pli_${index.toString(16).padStart(24, "0")}`,
        title: `The owner's message ${index}`,
        startsTurn: true,
        now,
      }),
    { now },
  );
}

describe("the work a turn is shown (ADR-0700)", () => {
  it("is the agent's own in this conversation, and no line when there is none", async () => {
    const { root, juno, orin } = await repository(22);
    await opened(root, (storage) => {
      backlog(storage);
      expect(terminalWorkContextLines(storage, session(juno))).toEqual([]);
      wrote(storage, juno, 0);
      wrote(storage, juno, 1);
      expect(terminalWorkContextLines(storage, session(juno))).toEqual([
        "Lervo work: 1 is yours (`lervo work list`).",
        `- pli_${"0".repeat(24)} "The owner's message 0": yours to do`,
      ]);
      expect(terminalWorkContextLines(storage, session(orin))).toEqual([]);
    });
  });

  it("adds what waits for the owner to a turn the owner's message started, and to no other", async () => {
    const { root, juno, orin } = await repository(22);
    await opened(root, (storage) => {
      wrote(storage, juno, 0);
      const now = new Date().toISOString();
      const by: WorkAgent = { kind: "agent", agentId: juno, workspaceId: CONVERSATION };
      const itemId = `pli_${"a".repeat(24)}`;
      const turnItemId = `pli_${"0".repeat(24)}`;
      const work = { itemId, by, to: by, turnItemId, title: "Choose a name", doneWhen: "chosen" };
      moveWork(storage, (ledger) => assignWork(ledger, { ...work, after: [], now }), { now });
      moveWork(storage, (ledger) => askWork(ledger, { itemId, by, to: OWNER }), { now });
      const waiting = [
        "Waiting for the owner; take up what the owner's message answers with `lervo work return`:",
        `- ${itemId} "Choose a name": it asks the owner`,
      ];
      const owner = terminalWorkContextLines(storage, session(juno), "Call it Parser.");
      expect(owner.slice(-2)).toEqual(waiting);
      for (const prompt of ["[Lervo room] From Orin (Reviewer):\nDone.", undefined])
        expect(terminalWorkContextLines(storage, session(juno), prompt).join("\n")).not.toContain(
          itemId,
        );
      expect(terminalWorkContextLines(storage, session(orin), "Call it Parser.")).toEqual([]);
    });
  });

  it("says when its own work waits for other work", async () => {
    const { root, juno, orin } = await repository(22);
    await opened(root, (storage) => {
      wrote(storage, juno, 0);
      const now = new Date().toISOString();
      const by: WorkAgent = { kind: "agent", agentId: juno, workspaceId: CONVERSATION };
      const turnItemId = `pli_${"0".repeat(24)}`;
      moveWork(
        storage,
        (ledger) =>
          assignWork(ledger, {
            itemId: `pli_${"a".repeat(24)}`,
            by,
            to: { ...by, agentId: orin },
            turnItemId,
            title: "Write it",
            doneWhen: "written",
            after: [],
            now,
          }),
        { now },
      );
      expect(terminalWorkContextLines(storage, session(juno))).toEqual([
        "Lervo work: 1 is yours (`lervo work list`).",
        `- ${turnItemId} "The owner's message 0": waits for work under it`,
      ]);
    });
  });

  it("reaches the turn of that agent's session, and no other's", async () => {
    const { root, juno, orin } = await repository(22);
    await opened(root, (storage) => {
      backlog(storage);
      wrote(storage, juno, 0);
    });
    const context = async (agentId: string | null) =>
      (
        await prepareTerminalPromptContext({
          root,
          provider: "claude",
          prompt: "Continue",
          observationId: "tobs_workcontext",
          workspaceBinding: null,
          timing: {
            measure: async (_id, run) => run(),
            measureChild: async (_id, _parent, run) => run(),
            finalize: () => null,
          },
          ...(agentId === null ? {} : { sessionAgent: Promise.resolve(session(agentId)) }),
        })
      ).additionalContext;
    expect(await context(juno)).toContain("Lervo work: 1 is yours");
    for (const other of [orin, null]) {
      const text = await context(other);
      expect(text).not.toContain("Lervo work:");
      expect(text).not.toContain("Lervo plan:");
    }
  });

  it("is nothing for a session that is no agent's", async () => {
    const { root, juno } = await repository(22);
    await opened(root, (storage) => {
      backlog(storage);
      wrote(storage, juno, 0);
      expect(terminalWorkContextLines(storage, null)).toEqual([]);
      expect(terminalWorkContextLines(storage, session(juno, null))).toEqual([]);
    });
  });

  it("is nothing before the records are on, and says so when they cannot be read", async () => {
    const { root, juno } = await repository(21);
    await opened(root, (storage) => {
      backlog(storage);
      expect(terminalWorkContextLines(storage, session(juno))).toEqual([]);
      const broken = {
        ...storage,
        events: {
          ...storage.events,
          list: () => {
            throw new Error("the store does not read");
          },
        },
      } as unknown as ProjectStorage;
      expect(terminalWorkContextLines(broken, session(juno))).toEqual([
        "Lervo could not read your work (work_unchecked). `lervo work list` tries again.",
      ]);
    });
  });
});
