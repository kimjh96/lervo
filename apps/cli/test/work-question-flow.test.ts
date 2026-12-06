// pli_98646d07 (2), with the real commands and store: a question for the owner is a record, the work
// that waits for the answer is assigned --after it in the same turn, and it starts by itself when the
// owner answers. Replays the menu work of 2026-12-03, which Yuna had to assign by hand.
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  askWork,
  assignWork,
  endWorkTurn,
  OWNER,
  ownersWork,
  ownerWrote,
  pendingWorkCalls,
  sha256,
  shownResults,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { moveWork, readWorkLedger } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { runWorkCommand } from "../src/work-command.js";
import { withLearned } from "./work-learned-fixture.js";
import {
  caller,
  CONVERSATION,
  io,
  launchSession,
  repository,
  sessionOf,
  useSessionFixture,
} from "./agent-session-fixture.js";

useSessionFixture();

const party = (agentId: string): WorkAgent => ({
  kind: "agent",
  agentId,
  workspaceId: CONVERSATION,
});
const digest = (agentId: string) => sha256(`claude\0${sessionOf(agentId)}`);
const words = (title: string) => ["--title", title, "--done-when", `${title} is finished`];

async function team() {
  const { root, juno, orin, commit } = await repository(22);
  const hired = io(root);
  await runAgentCommand(["hire", "--role", "designer", "--write", "--json"], hired.value);
  const mira = (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
  await launchSession(mira);
  const store = async <T>(use: (storage: ProjectStorage) => T): Promise<T> => {
    const storage = await openProjectStorage(root);
    try {
      return use(storage);
    } finally {
      await storage.close();
    }
  };
  const move = (decide: (ledger: WorkLedger) => WorkMove, by?: string) =>
    store((storage) =>
      moveWork(storage, decide, {
        now: new Date().toISOString(),
        ...(by === undefined ? {} : { providerSessionDigest: digest(by) }),
      }),
    );
  const ledger = () => store((storage) => readWorkLedger(storage));
  let messages = 0;
  return {
    yuna: juno,
    eren: orin,
    mira,
    commit,
    move,
    ledger,
    owner: async (agentId: string) => {
      messages += 1;
      const itemId = `pli_${messages.toString(16).padStart(24, "0")}`;
      return (
        await move(
          (current) =>
            ownerWrote(current, {
              agent: party(agentId),
              itemId,
              title: `Owner message ${messages}`,
              startsTurn: true,
              now: new Date().toISOString(),
            }),
          agentId,
        )
      ).itemId!;
    },
    called: async () =>
      pendingWorkCalls(await ledger(), new Date().toISOString()).map(({ agent, itemId }) => [
        agent.agentId,
        itemId,
      ]),
    begin: async (agentId: string) => {
      const call = pendingWorkCalls(await ledger(), new Date().toISOString()).find(
        ({ agent }) => agent.agentId === agentId,
      );
      if (call === undefined) throw new Error(`nothing calls ${agentId}`);
      const { itemId, revision } = call;
      await move(
        () => ({
          ok: true,
          itemId,
          events: [{ type: "plan.work.called", payload: { itemId, revision } }],
        }),
        agentId,
      );
      return itemId;
    },
    run: async (agentId: string, ...args: string[]) => {
      const session = io(root);
      const code = await runWorkCommand(
        [...withLearned(args), "--json"],
        session.value,
        caller(agentId),
      );
      expect(session.stderr).toEqual([]);
      const answer = JSON.parse(session.stdout.join(""));
      if (code !== 0) return { code: answer.error.code as string, itemId: null };
      const { record } = answer as { record: { itemId: string } };
      return { code: "ok", itemId: record.itemId };
    },
    end: (agentId: string, itemId: string) =>
      move((current) =>
        endWorkTurn(current, {
          agent: party(agentId),
          itemId,
          shown: shownResults(current, current.records.get(itemId)!).map((item) => ({
            itemId: item.itemId,
            revision: item.revision,
          })),
          ending: { kind: "normal" },
          changedFiles: false,
        }),
      ),
  };
}

describe("work chained after the owner's answer (pli_98646d07)", () => {
  it("starts the menu work by itself when the owner answers Mira's question", async () => {
    const at = await team();
    // The owner asks Yuna, who gives Mira the ADE doc conflicts.
    const root = await at.owner(at.yuna);
    const conflicts = (
      await at.run(at.yuna, "assign", "--to", at.mira, ...words("Doc conflicts"), "--parent", root)
    ).itemId!;
    await at.end(at.yuna, root);
    expect(await at.begin(at.mira)).toBe(conflicts);
    // Mira asks the owner, and gives Eren the menu work after the answer, in the same turn.
    const asked = await at.run(at.mira, "ask", "--to", "owner", "--title", "Menu shadow: A or B?");
    expect(asked.code).toBe("ok");
    const question = asked.itemId!;
    expect(question).not.toBe(conflicts);
    const menu = await at.run(
      at.mira,
      "assign",
      "--to",
      at.eren,
      ...words("Implement the approved menu"),
      "--after",
      question,
    );
    expect(menu.code).toBe("ok");
    await at.end(at.mira, conflicts);
    // Nothing starts, and nothing goes up, until the owner answers.
    expect(await at.called()).toEqual([]);
    expect((await at.ledger()).records.get(conflicts)).toMatchObject({ again: false });
    // The owner answers Mira; her turn takes the answer up and ends.
    const answer = await at.owner(at.mira);
    expect((await at.run(at.mira, "return", question)).code).toBe("ok");
    expect((await at.run(at.mira, "done", answer)).code).toBe("ok");
    await at.end(at.mira, answer);
    expect((await at.ledger()).records.get(question)).toMatchObject({ state: "done" });
    expect(await at.called()).toEqual([[at.eren, menu.itemId]]);
  });

  it("takes --title and --done-when only for a question for the owner", async () => {
    const at = await team();
    const root = await at.owner(at.yuna);
    const work = (
      await at.run(at.yuna, "assign", "--to", at.mira, ...words("Doc conflicts"), "--parent", root)
    ).itemId!;
    await at.end(at.yuna, root);
    await at.begin(at.mira);
    expect((await at.run(at.mira, "ask", "--title", "A or B?")).code).toBe("work_usage");
    // Without a title it is named after the work it asks about, and asked once.
    const first = await at.run(at.mira, "ask", "--to", "owner");
    expect((await at.ledger()).records.get(first.itemId!)).toMatchObject({
      title: "Doc conflicts",
      doneWhen: "The owner answers.",
      parentId: work,
    });
    expect((await at.run(at.mira, "ask", "--to", "owner")).itemId).toBe(first.itemId);
  });

  // pli_293d7c2c: replays pli_f8456c4b. Its worker asked the owner from a sub-conversation, the merge
  // made the question moot, and the same agent's `done` from the main conversation was refused.
  it("closes an owner question with a commit from another conversation of its asker", async () => {
    const at = await team();
    const sub: WorkAgent = {
      kind: "agent",
      agentId: at.yuna,
      workspaceId: `wsp_${"e".repeat(24)}`,
    };
    const itemId = `pli_${"f8456c4b".padEnd(24, "0")}`;
    const now = new Date().toISOString();
    await at.move((current) =>
      assignWork(current, {
        itemId,
        by: sub,
        to: sub,
        title: "Follow-up to #1075",
        doneWhen: "Reviewed and merged",
        after: [],
        now,
      }),
    );
    await at.move((current) => askWork(current, { itemId, by: sub, to: OWNER }));
    const owners = async () =>
      ownersWork(await at.ledger(), new Date().toISOString()).map(({ record }) => record.itemId);
    expect(await owners()).toEqual([itemId]);
    // Another agent is still refused; the asker closes it from the main conversation.
    expect((await at.run(at.mira, "done", itemId, "--commit", at.commit)).code).toBe(
      "work_not_yours",
    );
    expect((await at.run(at.yuna, "done", itemId, "--commit", at.commit)).code).toBe("ok");
    expect((await at.ledger()).records.get(itemId)).toMatchObject({
      state: "done",
      worker: sub,
      result: { commit: at.commit },
    });
    expect(await owners()).toEqual([]);
  });
});
