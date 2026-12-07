// ADR-0765: the owner's delegate takes, sends back, and drops what the owner holds, with the real
// command, store, and agent registry, and the change says it was made for the owner.
import type { WorkforceAgent } from "@lervo/agent-workforce";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  assignWork,
  endWorkTurn,
  finishWork,
  OWNER,
  ownerWrote,
  pendingWorkCalls,
  sha256,
  returnWork,
  shownResults,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { moveWork, readWorkLedger } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { became } from "../src/terminal-work-elsewhere.js";
import { runWorkCommand } from "../src/work-command.js";
import { isOwnerDelegate, ownerDelegateFor } from "../src/work-owner-delegate.js";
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

const party = (agentId: string) => ({ kind: "agent" as const, agentId, workspaceId: CONVERSATION });
const digest = (agentId: string) => sha256(`claude\0${sessionOf(agentId)}`);

const agent = (fields: Partial<WorkforceAgent>): WorkforceAgent =>
  ({
    agentId: "agt_po",
    status: "active",
    roleId: "product-owner",
    parentAgentId: null,
    origin: "team",
    ...fields,
  }) as WorkforceAgent;

describe("isOwnerDelegate (ADR-0765)", () => {
  it("is the active product owner the owner hired, and no other agent", () => {
    expect(isOwnerDelegate([agent({})], "agt_po")).toBe(true);
    // An agent hired before origins were recorded has none.
    const { origin: _origin, ...unmarked } = agent({});
    expect(isOwnerDelegate([unmarked as WorkforceAgent], "agt_po")).toBe(true);
    expect(isOwnerDelegate([agent({})], "agt_other")).toBe(false);
    expect(isOwnerDelegate([agent({ roleId: "developer" })], "agt_po")).toBe(false);
    expect(isOwnerDelegate([agent({ parentAgentId: "agt_lead" })], "agt_po")).toBe(false);
    expect(isOwnerDelegate([agent({ status: "suspended" })], "agt_po")).toBe(false);
    expect(isOwnerDelegate([agent({ origin: "lervo" })], "agt_po")).toBe(false);
  });
});

async function room() {
  const { root, juno, orin } = await repository(22);
  const hired = io(root);
  expect(
    await runAgentCommand(["hire", "--role", "product-owner", "--write", "--json"], hired.value),
    hired.stderr.join(""),
  ).toBe(0);
  const yuna = (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
  await launchSession(yuna);
  const store = async <T>(use: (storage: ProjectStorage) => T): Promise<T> => {
    const storage = await openProjectStorage(root);
    try {
      return use(storage);
    } finally {
      await storage.close();
    }
  };
  const move = (decide: (ledger: WorkLedger) => WorkMove, by: string) =>
    store((storage) =>
      moveWork(storage, decide, {
        now: new Date().toISOString(),
        providerSessionDigest: digest(by),
      }),
    );
  const ledger = () => store((storage) => readWorkLedger(storage));
  const end = (agentId: string, itemId: string) =>
    move((current) => {
      const record = current.records.get(itemId)!;
      return endWorkTurn(current, {
        agent: party(agentId),
        itemId,
        shown: shownResults(current, record).map((item) => ({
          itemId: item.itemId,
          revision: item.revision,
        })),
        ending: { kind: "normal" },
        changedFiles: false,
      });
    }, agentId);
  /** The owner asks Juno, whose turns change nothing until the work stops at the top. */
  const stoppedAtTop = async () => {
    const itemId = `pli_${"a".repeat(24)}`;
    await move(
      (current) =>
        ownerWrote(current, {
          agent: party(juno),
          itemId,
          title: "Owner message",
          startsTurn: true,
          now: new Date().toISOString(),
        }),
      juno,
    );
    await end(juno, itemId);
    const call = pendingWorkCalls(await ledger(), new Date().toISOString()).find(
      ({ agent: called }) => called.agentId === juno,
    )!;
    await move(
      () => ({
        ok: true,
        itemId,
        events: [{ type: "plan.work.called", payload: { itemId, revision: call.revision } }],
      }),
      juno,
    );
    await end(juno, itemId);
    expect((await ledger()).records.get(itemId)?.with).toEqual(OWNER);
    return itemId;
  };
  /** Orin's result of work Juno gave, sent back twice with nothing new, so rule 2 sent it to the owner. */
  const resultAtTop = async () => {
    const itemId = `pli_${"b".repeat(24)}`;
    const by = (agentId: string) => party(agentId);
    const now = () => new Date().toISOString();
    await move(
      (current) =>
        assignWork(current, {
          itemId,
          by: by(juno),
          to: by(orin),
          parentId: null,
          title: "Parser",
          doneWhen: "it parses",
          after: [],
          now: now(),
        }),
      juno,
    );
    for (let round = 0; round < 2; round += 1) {
      await move(
        (current) =>
          finishWork(current, {
            itemId,
            by: by(orin),
            turnItemId: itemId,
            result: { commit: null, branch: null, verdict: null, messageDigest: null },
            now: now(),
          }),
        orin,
      );
      await move((current) => returnWork(current, { itemId, by: by(juno) }), juno);
    }
    expect((await ledger()).records.get(itemId)?.with).toEqual(OWNER);
    return itemId;
  };
  const run = async (agentId: string, ...args: string[]) => {
    const session = io(root);
    const code = await runWorkCommand(args, session.value, caller(agentId));
    return { code, stdout: session.stdout.join(""), stderr: session.stderr.join("") };
  };
  return { root, juno, orin, yuna, ledger, stoppedAtTop, resultAtTop, run };
}

describe("who changed it, said to its worker (ADR-0765)", () => {
  it("names the delegate and that it was for the owner", () => {
    const yuna = party("agt_yuna");
    expect(became.dropped(yuna, true)).toBe(
      "agt_yuna, for the owner, dropped it; stop working on it.",
    );
    expect(became.dropped(yuna)).toBe("agt_yuna dropped it; stop working on it.");
    expect(became.aside(yuna, true)).toBe(
      "agt_yuna, for the owner, put it aside; stop working on it until it comes back.",
    );
  });
});

describe("lervo work for the owner (ADR-0765)", () => {
  it("lists what the owner holds to its delegate alone, and drops it for the owner", async () => {
    const at = await room();
    const itemId = await at.stoppedAtTop();
    const listed = await at.run(at.yuna, "list");
    expect(listed.stdout).toContain("Held by the owner, yours to act on for the owner:");
    expect(listed.stdout).toContain(itemId);
    expect((await at.run(at.orin, "list")).stdout).not.toContain(itemId);

    const refused = await at.run(at.orin, "drop", itemId, "--json");
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout).error.code).toBe("work_not_yours");

    const dropped = await at.run(at.yuna, "drop", itemId);
    expect(dropped).toMatchObject({ code: 0, stderr: "" });
    expect(dropped.stdout).toBe(`Dropped ${itemId} "Owner message" for the owner.\n`);
    expect((await at.ledger()).records.get(itemId)?.state).toBe("cancelled");
  });

  it("takes a result the owner holds for the owner", async () => {
    const at = await room();
    const itemId = await at.resultAtTop();
    const taken = await at.run(at.yuna, "done", itemId);
    expect(taken).toMatchObject({ code: 0, stderr: "" });
    expect(taken.stdout).toBe(`Accepted the result of ${itemId} "Parser" for the owner.\n`);
    expect((await at.ledger()).records.get(itemId)?.state).toBe("done");
  });

  it("sends it back to its worker for the owner, and says so in JSON", async () => {
    const at = await room();
    const itemId = await at.stoppedAtTop();
    const sent = await at.run(at.yuna, "return", itemId, "--json");
    expect(sent.code).toBe(0);
    const answer = JSON.parse(sent.stdout);
    expect(answer).toMatchObject({ action: "return", changed: true, forOwner: true });
    expect(answer.record.with).toEqual(party(at.juno));
  });

  it("reads the agents only for a record the owner holds, and starts over when the owner came to hold it", async () => {
    const at = await room();
    const itemId = await at.stoppedAtTop();
    const held = await at.ledger();
    // A root with no agents refuses only where it must read them.
    const missing = `${at.root}-missing`;
    await expect(ownerDelegateFor(missing, held, itemId, at.yuna)).rejects.toMatchObject({
      code: "agent_registry_unreadable",
    });
    const elsewhere = await ownerDelegateFor(missing, held, "pli_unknown", at.yuna);
    expect(elsewhere.delegate).toBe(false);
    expect(elsewhere.current(held)).toBe(true);
    const unheld = { ...held, records: new Map([...held.records].filter(([id]) => id !== itemId)) };
    const read = await ownerDelegateFor(at.root, unheld, itemId, at.yuna);
    expect(read.delegate).toBe(false);
    expect(read.current(held)).toBe(false);
    expect((await ownerDelegateFor(at.root, held, itemId, at.yuna)).delegate).toBe(true);
    expect((await ownerDelegateFor(at.root, held, itemId, at.orin)).delegate).toBe(false);
  });
});
