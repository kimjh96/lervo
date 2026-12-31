// ADR-0765: the owner's delegate takes, sends back, and drops what the owner holds, with the real
// command, store, and agent registry, and the change says it was made for the owner.
import { listAgents, type WorkforceAgent } from "@lervo/agent-workforce";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  derivedMap,
  RECORD_SHAPE,
  assignWork,
  endWorkTurn,
  finishWork,
  OWNER,
  ownerWrote,
  pendingWorkCalls,
  sha256,
  returnWork,
  SEND_BACKS_WITHOUT_A_COMMIT,
  shownResults,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
  NOTHING_LANDED,
} from "@lervo/repository-knowledge";
import { moveWork, readWorkLedger } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import {
  hostedLaunchRecordsPath,
  markHostedWorkspaceRetired,
  readHostedLaunchRecords,
  recordHostedLaunch,
} from "../src/hosted-launch-records.js";
import { became } from "../src/terminal-work-elsewhere.js";
import { workCallText } from "../src/work-call-text.js";
import { runWorkCommand } from "../src/work-command.js";
import { isOwnerDelegate, ownerDelegateFor } from "../src/work-owner-delegate.js";
import { ownerDelegateOf } from "../src/work-room-deliveries.js";
import { residentRoomPorts } from "../src/work-link-resident.js";
import {
  OwnerDelegates,
  ownerDelegateParty,
  ownerDelegateStamp,
} from "../src/work-room-owner-delegate.js";
import {
  caller,
  CONVERSATION,
  io,
  launchSession,
  repository,
  sessionOf,
  sessionStateDirectory,
  useSessionFixture,
} from "./agent-session-fixture.js";
import { withLearned } from "./work-learned-fixture.js";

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
  /** Orin's result of work Juno gave, sent back until rule 2 sent it to the owner. */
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
    for (let round = 0; round <= SEND_BACKS_WITHOUT_A_COMMIT; round += 1) {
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
  }, 30_000);

  it("takes a result the owner holds for the owner", async () => {
    const at = await room();
    const itemId = await at.resultAtTop();
    const taken = await at.run(at.yuna, "done", itemId);
    expect(taken).toMatchObject({ code: 0, stderr: "" });
    // ADR-0846: taking the result judges the checks of the role of the agent that did the work.
    const worker = (await at.ledger()).records.get(itemId)!.worker;
    expect(taken.stdout).toBe(
      [
        `Accepted the result of ${itemId} "Parser" for the owner.`,
        `Role checks of developer for ${worker.kind === "agent" ? worker.agentId : ""} with no commit: 0 passed, 0 failed, 1 unknown.`,
        "  unknown development.artifact-schema (artifact_schema): role_check_unread",
        "",
      ].join("\n"),
    );
    expect((await at.ledger()).records.get(itemId)?.state).toBe("done");
  }, 30_000);

  // pli_a15e2274: the JSON answer carries the checks the done judged, as the text answer does.
  it("answers the role checks a done judged in JSON", async () => {
    const at = await room();
    const itemId = await at.resultAtTop();
    const worker = (await at.ledger()).records.get(itemId)!.worker;
    const taken = await at.run(at.yuna, "done", itemId, "--json");
    expect(taken).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(taken.stdout)).toMatchObject({
      action: "done",
      changed: true,
      roleChecks: {
        agentId: worker.kind === "agent" ? worker.agentId : null,
        commit: null,
        roleId: "developer",
        unread: null,
        checks: [{ checkId: "development.artifact-schema", status: "unknown" }],
      },
    });
  }, 30_000);

  it("sends it back to its worker for the owner, and says so in JSON", async () => {
    const at = await room();
    const itemId = await at.stoppedAtTop();
    const sent = await at.run(at.yuna, ...withLearned(["return", itemId, "--json"]));
    expect(sent.code).toBe(0);
    const answer = JSON.parse(sent.stdout);
    expect(answer).toMatchObject({ action: "return", changed: true, forOwner: true });
    expect(answer.record.with).toEqual(party(at.juno));
  }, 30_000);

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
    const records = derivedMap(held.records, RECORD_SHAPE);
    records.delete(itemId);
    const unheld = { ...held, records };
    const read = await ownerDelegateFor(at.root, unheld, itemId, at.yuna);
    expect(read.delegate).toBe(false);
    expect(read.current(held)).toBe(false);
    expect((await ownerDelegateFor(at.root, held, itemId, at.yuna)).delegate).toBe(true);
    expect((await ownerDelegateFor(at.root, held, itemId, at.orin)).delegate).toBe(false);
  }, 30_000);
});

describe("the work room calls the owner's delegate (ADR-0768)", () => {
  const launches = () =>
    hostedLaunchRecordsPath({ LERVO_USER_STATE_DIRECTORY: sessionStateDirectory() });
  /** Yuna's session started again in another conversation, as a later launch records it. */
  const launchedIn = async (agentId: string, workspaceId: string) => {
    const last = (await readHostedLaunchRecords(launches())).findLast(
      (record) => record.agentId === agentId,
    )!;
    await recordHostedLaunch(launches(), { ...last, workspaceId });
  };

  it("calls the delegate in its newest conversation that was not removed", async () => {
    const at = await room();
    expect(await ownerDelegateParty(at.root, launches())).toEqual(party(at.yuna));
    const later = `wsp_${"e".repeat(24)}`;
    await launchedIn(at.yuna, later);
    expect(await ownerDelegateParty(at.root, launches())).toEqual({
      ...party(at.yuna),
      workspaceId: later,
    });
    await markHostedWorkspaceRetired(launches(), later, new Date().toISOString());
    expect(await ownerDelegateParty(at.root, launches())).toEqual(party(at.yuna));
    await markHostedWorkspaceRetired(launches(), CONVERSATION, new Date().toISOString());
    expect(await ownerDelegateParty(at.root, launches())).toBeNull();
  }, 30_000);

  it("finds none in a project without a delegate, and throws on a registry that does not read", async () => {
    const { root } = await repository(22);
    expect(await ownerDelegateParty(root, launches())).toBeNull();
    await expect(ownerDelegateParty(`${root}-missing`, launches())).rejects.toBeDefined();
  }, 30_000);

  it("reads the delegate once for a call it has not judged, and again only when a record or a conversation changes", async () => {
    const at = await room();
    const asked: string[] = [];
    const reported: unknown[] = [];
    const portOf = (read: (root: string) => Promise<WorkAgent | null>) => {
      const delegates = new OwnerDelegates(read, (root) => ownerDelegateStamp(root, launches()));
      return {
        ownerDelegate: {
          of: (root: string, ledger: WorkLedger) => delegates.of(root, ledger),
          unreadable: (_root: string, error: unknown) => reported.push(error),
        },
      };
    };
    const ports = portOf(async (root) => {
      asked.push(root);
      return ownerDelegateParty(root, launches());
    });
    expect(await ownerDelegateOf(ports, at.root, await at.ledger())).toBeNull();
    expect(asked).toEqual([]);
    const itemId = await at.stoppedAtTop();
    const ledger = await at.ledger();
    expect(await ownerDelegateOf(ports, at.root, ledger)).toEqual(party(at.yuna));
    expect(asked).toEqual([at.root]);
    // pli_5858e4bf: a call it judged is not read for again, as the delegate's own work that went up
    // would have been on every pass.
    expect(await ownerDelegateOf(ports, at.root, ledger)).toEqual(party(at.yuna));
    expect(asked).toHaveLength(1);
    const calls = pendingWorkCalls(ledger, new Date().toISOString(), party(at.yuna));
    expect(calls).toEqual([
      {
        itemId,
        revision: ledger.records.get(itemId)!.revision,
        made: ledger.records.get(itemId)!.revision,
        agent: party(at.yuna),
      },
    ]);
    // A conversation that starts may be the delegate's newest, so it is read again.
    const later = `wsp_${"e".repeat(24)}`;
    await launchedIn(at.yuna, later);
    expect(await ownerDelegateOf(ports, at.root, ledger)).toEqual({
      ...party(at.yuna),
      workspaceId: later,
    });
    expect(asked).toHaveLength(2);
    // A record that changes may be called anew, so it is read again, with the same conversations.
    const record = ledger.records.get(itemId)!;
    const records = derivedMap(ledger.records, RECORD_SHAPE);
    records.set(itemId, { ...record, revision: record.revision + 1 });
    const changed = { ...ledger, records };
    expect(await ownerDelegateOf(ports, at.root, changed)).not.toBeNull();
    expect(asked).toHaveLength(3);
    // Once its call is delivered, it is not read or called again until the record changes.
    const called = {
      ...ledger,
      called: new Map([...ledger.called, [itemId, calls[0]!.revision]]),
    };
    expect(await ownerDelegateOf(ports, at.root, called)).toBeNull();
    expect(asked).toHaveLength(3);
    expect(pendingWorkCalls(called, new Date().toISOString(), party(at.yuna))).toEqual([]);
    // A registry that does not read makes no call this pass, says so, and is read again next pass.
    const failing = portOf(() => Promise.reject(new Error("unreadable")));
    expect(await ownerDelegateOf(failing, at.root, ledger)).toBeNull();
    expect(await ownerDelegateOf(failing, at.root, ledger)).toBeNull();
    expect(reported).toEqual([new Error("unreadable"), new Error("unreadable")]);
    expect(await ownerDelegateOf({}, at.root, ledger)).toBeNull();
  }, 30_000);

  it("reads again when the delegate is suspended or retired, and calls nobody then", async () => {
    const at = await room();
    let reads = 0;
    const delegates = new OwnerDelegates(
      (root) => {
        reads += 1;
        return ownerDelegateParty(root, launches());
      },
      (root) => ownerDelegateStamp(root, launches()),
    );
    const status = async (agentId: string, to: string) => {
      const changed = io(at.root);
      const { revision } = (await listAgents(at.root)).find((one) => one.agentId === agentId)!;
      const code = await runAgentCommand(
        ["status", "--agent", agentId, "--status", to, "--revision", `${revision}`, "--write"],
        changed.value,
      );
      expect(code, changed.stderr.join("")).toBe(0);
    };
    await at.stoppedAtTop();
    const ledger = await at.ledger();
    expect(await delegates.of(at.root, ledger)).toEqual(party(at.yuna));
    expect(reads).toBe(1);
    // pli_5858e4bf: the registry changed, so what was judged may no longer hold.
    await status(at.yuna, "suspended");
    expect(await delegates.of(at.root, ledger)).toBeNull();
    expect(reads).toBe(2);
    expect(pendingWorkCalls(ledger, new Date().toISOString(), null)).toEqual([]);
    expect(await delegates.of(at.root, ledger)).toBeNull();
    expect(reads).toBe(2);
    await status(at.yuna, "active");
    expect(await delegates.of(at.root, ledger)).toEqual(party(at.yuna));
    await status(at.yuna, "retired");
    expect(await delegates.of(at.root, ledger)).toBeNull();
    expect(reads).toBe(4);
  }, 30_000);

  it("says in the resident what did not read, by its code and its error's names, never its words", () => {
    const reported: string[] = [];
    const ports = residentRoomPorts(
      () => undefined,
      (message) => reported.push(message),
      () => undefined,
    );
    const cause = Object.assign(new Error("open /repository/.lervo secret detail"), {
      code: "ENOENT",
    });
    const error = new Error("secret detail", { cause });
    ports.ownerDelegate?.unreadable("/repository", error);
    ports.unreadable("/repository", Object.assign(new SyntaxError("secret detail"), { code: 7 }));
    expect(reported).toEqual([
      "owner_delegate_unreadable error=Error cause=Error:ENOENT",
      "work_records_unreadable error=SyntaxError:7",
    ]);
  });

  it("shows the code of why a held end could not be saved at its command's end, and none without one (pli_c7cb2628)", () => {
    const shown: unknown[] = [];
    const ports = residentRoomPorts(
      () => undefined,
      () => undefined,
      (sessionId, code, parameters) => shown.push([sessionId, code, parameters]),
    );
    const cause = Object.assign(new Error("/repository secret detail"), {
      code: "event_writer_coordinate_invalid",
    });
    ports.unrecorded("ses_held", new Error("secret detail", { cause }));
    ports.unrecorded("ses_held", new Error("secret detail"));
    expect(shown).toEqual([
      ["ses_held", "work_turn_unrecorded", { code: "event_writer_coordinate_invalid" }],
      ["ses_held", "work_turn_unrecorded", undefined],
    ]);
  });

  it("logs in the resident a turn end whose commits or pushed heads could not be read (pli_9fdc9c26)", () => {
    const reported: string[] = [];
    const ports = residentRoomPorts(
      () => undefined,
      (message) => reported.push(message),
      () => undefined,
    );
    const error = Object.assign(new Error("/repository secret detail"), { code: "EACCES" });
    const turn = { itemId: "pli_9fdc9c26", agentId: "agt_noel", session: "sha256:abc" };
    ports.commitsUnknown?.({ ...turn, reason: "worktree_unreadable", error });
    ports.pushesUnknown?.({ ...turn, error });
    expect(reported).toEqual([
      "work_turn_commits_unknown reason=worktree_unreadable item=pli_9fdc9c26 agent=agt_noel session=sha256:abc error=Error:EACCES",
      "work_turn_pushes_unknown item=pli_9fdc9c26 agent=agt_noel session=sha256:abc error=Error:EACCES",
    ]);
  });

  it("logs in the resident what became of each call, by its digest and never its session (pli_14bd4574)", () => {
    const reported: string[] = [];
    const ports = residentRoomPorts(
      () => undefined,
      (message) => reported.push(message),
      () => undefined,
    );
    ports.callTraced?.({
      call: {
        itemId: "pli_70ca9a7c",
        revision: 2,
        made: 2,
        agent: { kind: "agent", agentId: "agt_eren", workspaceId: "wsp_room" },
      },
      outcome: "held_end",
      session: "sha256:abc",
      waitedS: 7,
    });
    expect(reported).toEqual([
      "work_call_held reason=held_end item=pli_70ca9a7c revision=2 agent=agt_eren session=sha256:abc waited=7s",
    ]);
  });

  it("asks the resident's work link whether a turn runs with the time a record changed (pli_da69b098)", () => {
    const asked: [string, string | undefined][] = [];
    let link: Parameters<typeof residentRoomPorts>[0] extends () => infer L ? L : never;
    const ports = residentRoomPorts(
      () => link,
      () => undefined,
      () => undefined,
    );
    // Before the link is made, no turn is known to run.
    expect(ports.runs("juno", "2026-12-02T10:01:00.000Z")).toBe(false);
    link = {
      runs: (sessionId, at) => (asked.push([sessionId, at]), at === undefined),
      judging: () => false,
      stopUnsaved: () => false,
      handsOut: () => true,
    };
    expect(ports.runs("juno", "2026-12-02T10:01:00.000Z")).toBe(false);
    expect(ports.runs("juno")).toBe(true);
    expect(asked).toEqual([
      ["juno", "2026-12-02T10:01:00.000Z"],
      ["juno", undefined],
    ]);
  });

  it("asks the resident's work link whether a session's end waits to be judged (pli_3c0801e7)", () => {
    const asked: string[] = [];
    let link: Parameters<typeof residentRoomPorts>[0] extends () => infer L ? L : never;
    const ports = residentRoomPorts(
      () => link,
      () => undefined,
      () => undefined,
    );
    // Before the link is made, no end waits here.
    expect(ports.judging("juno")).toBe(false);
    link = {
      runs: () => false,
      judging: (sessionId) => (asked.push(sessionId), sessionId === "juno"),
      stopUnsaved: () => false,
      handsOut: () => true,
    };
    expect(ports.judging("juno")).toBe(true);
    expect(ports.judging("orin")).toBe(false);
    expect(asked).toEqual(["juno", "orin"]);
  });

  it("asks the resident's work link whether an agent's stop waits to be saved (Bora, #1740)", () => {
    const asked: [string, string | null][] = [];
    let link: Parameters<typeof residentRoomPorts>[0] extends () => infer L ? L : never;
    const ports = residentRoomPorts(
      () => link,
      () => undefined,
      () => undefined,
    );
    const juno = { workspaceId: "wsp_room", agentId: "agt_juno" };
    // Before the link is made, no stop of this process holds an agent.
    expect(ports.stopUnsaved(juno, "juno")).toBe(false);
    link = {
      runs: () => false,
      judging: () => false,
      stopUnsaved: ({ agentId }, sessionId) => (asked.push([agentId, sessionId]), true),
      handsOut: () => true,
    };
    expect(ports.stopUnsaved(juno, "juno")).toBe(true);
    expect(ports.stopUnsaved(juno, null)).toBe(true);
    expect(asked).toEqual([
      ["agt_juno", "juno"],
      ["agt_juno", null],
    ]);
  });

  it("asks the resident's work link whether it still gives calls out (pli_3c8d04bb)", () => {
    let handing = true;
    let link: Parameters<typeof residentRoomPorts>[0] extends () => infer L ? L : never;
    const ports = residentRoomPorts(
      () => link,
      () => undefined,
      () => undefined,
    );
    // Before the link is made, the process has not been told to stop giving calls out.
    expect(ports.handsOut()).toBe(true);
    link = {
      runs: () => false,
      judging: () => false,
      stopUnsaved: () => false,
      handsOut: () => handing,
    };
    expect(ports.handsOut()).toBe(true);
    handing = false;
    expect(ports.handsOut()).toBe(false);
  });

  it("tells the delegate that the owner holds it and what it may do", async () => {
    const at = await room();
    const itemId = await at.stoppedAtTop();
    const ledger = await at.ledger();
    const { text } = workCallText({
      ledger,
      record: ledger.records.get(itemId)!,
      shown: [],
      landed: { landed: NOTHING_LANDED, misses: new Map() },
      message: { from: null, text: "Lervo calls you on what the owner holds." },
      nameOf: (who) => (who.kind === "agent" ? who.agentId : who.kind),
    });
    expect(text).toContain("The owner holds this work (it stopped), and you act for the owner.");
    expect(text).toContain(`\`lervo work done ${itemId}\``);
    expect(text).toContain(`\`lervo work return ${itemId} --reason <text>\``);
    expect(text).toContain(`\`lervo work drop ${itemId}\``);
    expect(text).toContain("What you leave stays in the owner's list.");
  }, 30_000);
});
