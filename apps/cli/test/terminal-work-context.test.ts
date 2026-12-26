import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  askWork,
  assignWork,
  dropWork,
  finishWork,
  LayeredMap,
  OWNER,
  ownerStopped,
  ownerWrote,
  retireParty,
  sha256,
  type WorkAgent,
  withTurnNames,
} from "@lervo/repository-knowledge";
import {
  capturePlanItem,
  moveWork,
  readWorkLedger,
  recordWorkCalled,
  writeTurnJudgments,
  type TurnJudgmentEntry,
} from "@lervo/repository-knowledge-runtime";
import { describe, expect, it, vi } from "vitest";

import { OWNER_RULE_REPEATS_UNREAD } from "../src/owner-rule-repeat-attention.js";
import { prepareTerminalPromptContext } from "../src/terminal-prompt-context.js";
import { terminalWorkContext, terminalWorkOf } from "../src/terminal-work-context.js";
import { CONVERSATION, repository, sessionOf, useSessionFixture } from "./agent-session-fixture.js";
import { expectGuidedReturnsNameTheirWork } from "./guided-return-fixture.js";

useSessionFixture();

async function opened<T>(root: string, read: (storage: ProjectStorage) => T): Promise<Awaited<T>> {
  const storage = await openProjectStorage(root);
  try {
    // Awaited, so storage stays open until an asynchronous read settles.
    return await read(storage);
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

/** Everything a turn is shown of the work, in its order. */
async function terminalWorkContextLines(
  ...input: Parameters<typeof terminalWorkContext>
): Promise<string[]> {
  const { headline, lines } = await terminalWorkContext(...input);
  return headline === null ? [...lines] : [headline, ...lines];
}

const session = (agentId: string, conversationId: string | null = CONVERSATION) => ({
  agentId,
  conversationId,
});

const digest = (agentId: string) => sha256(`claude\0${sessionOf(agentId)}`);

/** The owner writes to the agent, which starts the turn of its session. */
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
    { now, providerSessionDigest: digest(agentId) },
  );
}

describe("the work a turn is shown (ADR-0700)", () => {
  it("is the agent's own in this conversation, and no line when there is none", async () => {
    const { root, juno, orin } = await repository(22);
    await opened(root, async (storage) => {
      backlog(storage);
      expect(await terminalWorkContextLines(storage, session(juno))).toEqual([]);
      wrote(storage, juno, 0);
      wrote(storage, juno, 1);
      expect(await terminalWorkContextLines(storage, session(juno))).toEqual([
        "Lervo work: 1 is yours (`lervo work list`).",
        `- pli_${"0".repeat(24)} "The owner's message 0": yours to do`,
      ]);
      expect(await terminalWorkContextLines(storage, session(orin))).toEqual([]);
    });
  });

  it("adds what waits for the owner to a turn the owner's message started, and to no other", async () => {
    const { root, juno, orin } = await repository(22);
    await opened(root, async (storage) => {
      wrote(storage, juno, 0);
      const now = new Date().toISOString();
      const by: WorkAgent = { kind: "agent", agentId: juno, workspaceId: CONVERSATION };
      const itemId = `pli_${"a".repeat(24)}`;
      const turnItemId = `pli_${"0".repeat(24)}`;
      const work = {
        itemId,
        by,
        to: by,
        parentId: turnItemId,
        title: "Choose a name",
        doneWhen: "chosen",
      };
      moveWork(storage, (ledger) => assignWork(ledger, { ...work, after: [], now }), { now });
      moveWork(storage, (ledger) => askWork(ledger, { itemId, by, to: OWNER }), { now });
      const waiting = [
        "Waiting for the owner; take up what the owner's message answers with `lervo work return <item-id>`:",
        `- ${itemId} "Choose a name": it asks the owner`,
      ];
      const shown = async () => terminalWorkContextLines(storage, session(juno), digest(juno));
      // The owner answers, which starts a turn of this session.
      wrote(storage, juno, 0);
      const owner = await shown();
      expect(owner[0]).toBe("Lervo work: 1 is yours, 1 waits for the owner (`lervo work list`).");
      expect(owner.slice(-2)).toEqual(waiting);
      await expectGuidedReturnsNameTheirWork(waiting[0]!, root, juno);
      // Not for a session the owner did not write to, or one the records do not know.
      expect(await terminalWorkContextLines(storage, session(juno), digest(orin))).not.toContain(
        waiting[1],
      );
      expect(await terminalWorkContextLines(storage, session(juno))).not.toContain(waiting[1]);
      expect(await terminalWorkContextLines(storage, session(orin), digest(orin))).toEqual([]);
      // The session's next turn is for other work, which the owner did not start.
      const input = { now, providerSessionDigest: digest(juno) };
      recordWorkCalled(storage, { itemId, revision: 2 }, input);
      expect(await shown()).not.toContain(waiting[1]);
    });
  });

  it("takes no other change of a record for the owner's message", async () => {
    const { root, juno, orin } = await repository(22);
    const by: WorkAgent = { kind: "agent", agentId: juno, workspaceId: CONVERSATION };
    const to: WorkAgent = { ...by, agentId: orin };
    const turnItemId = `pli_${"0".repeat(24)}`;
    const waits = `pli_${"a".repeat(24)}`;
    const given = `pli_${"b".repeat(24)}`;
    await opened(root, async (storage) => {
      const now = new Date().toISOString();
      const move = (decide: Parameters<typeof moveWork>[1]) => moveWork(storage, decide, { now });
      const work = (itemId: string, receiver: WorkAgent, title: string) => ({
        itemId,
        by,
        to: receiver,
        parentId: turnItemId,
        title,
        doneWhen: title,
        after: [],
        now,
      });
      const called = (itemId: string) => {
        const { revision } = readWorkLedger(storage).records.get(itemId)!;
        recordWorkCalled(
          storage,
          { itemId, revision },
          {
            now,
            providerSessionDigest: digest(juno),
          },
        );
      };
      const asked = async () =>
        (await terminalWorkContextLines(storage, session(juno), digest(juno)))
          .join("\n")
          .includes(waits);
      wrote(storage, juno, 0);
      move((ledger) => assignWork(ledger, work(waits, by, "Choose")));
      move((ledger) => askWork(ledger, { itemId: waits, by, to: OWNER }));
      move((ledger) => assignWork(ledger, work(given, to, "Write it")));
      expect(await asked()).toBe(true);
      // A message that reached a turn which already ran has its own turn still to come.
      move((ledger) =>
        ownerWrote(ledger, { agent: by, itemId: given, title: "More", startsTurn: false, now }),
      );
      expect(await asked()).toBe(false);
      // A teammate's result calls for the same record.
      move((ledger) => dropWork(ledger, { itemId: waits, by, aside: true }));
      move((ledger) =>
        finishWork(ledger, {
          itemId: given,
          by: to,
          turnItemId: given,
          result: { commit: null, branch: null, verdict: null, messageDigest: null },
          now,
        }),
      );
      called(turnItemId);
      const ledger = readWorkLedger(storage);
      expect(ledger.causedBy.get(turnItemId)?.kind).toBe("agent");
      const waiting = `pli_${"c".repeat(24)}`;
      move((latest) => assignWork(latest, work(waiting, by, "Again")));
      move((latest) => askWork(latest, { itemId: waiting, by, to: OWNER }));
      expect(
        (await terminalWorkContextLines(storage, session(juno), digest(juno))).join("\n"),
      ).not.toContain(waiting);
    });
  });

  it("takes work that came back from a removed teammate for no word of the owner's", async () => {
    const { root, juno, orin } = await repository(22);
    const by: WorkAgent = { kind: "agent", agentId: juno, workspaceId: CONVERSATION };
    const gone: WorkAgent = { ...by, agentId: orin };
    const turnItemId = `pli_${"0".repeat(24)}`;
    const given = `pli_${"b".repeat(24)}`;
    await opened(root, async (storage) => {
      const now = new Date().toISOString();
      const move = (decide: Parameters<typeof moveWork>[1]) => moveWork(storage, decide, { now });
      wrote(storage, orin, 0);
      move((ledger) =>
        assignWork(ledger, {
          itemId: given,
          by: gone,
          to: by,
          parentId: turnItemId,
          title: "Write it",
          doneWhen: "written",
          after: [],
          now,
        }),
      );
      // Its requester goes before Juno's turn begins, so the owner stands above it.
      move((ledger) => retireParty(ledger, { party: gone, lead: gone }));
      const { revision, requester } = readWorkLedger(storage).records.get(given)!;
      expect(requester.kind).toBe("owner");
      recordWorkCalled(
        storage,
        { itemId: given, revision },
        {
          now,
          providerSessionDigest: digest(juno),
        },
      );
      const waiting = `pli_${"c".repeat(24)}`;
      move((ledger) =>
        assignWork(ledger, {
          itemId: waiting,
          by,
          to: by,
          parentId: given,
          title: "Choose",
          doneWhen: "chosen",
          after: [],
          now,
        }),
      );
      move((ledger) => askWork(ledger, { itemId: waiting, by, to: OWNER }));
      expect(
        (await terminalWorkContextLines(storage, session(juno), digest(juno))).join("\n"),
      ).not.toContain(waiting);
    });
  });

  it("takes an inherited result of its own for no word of the owner's", async () => {
    const { root, juno, orin } = await repository(22);
    const by: WorkAgent = { kind: "agent", agentId: juno, workspaceId: CONVERSATION };
    const gone: WorkAgent = { ...by, agentId: orin };
    const turnItemId = `pli_${"0".repeat(24)}`;
    const given = `pli_${"b".repeat(24)}`;
    const waiting = `pli_${"c".repeat(24)}`;
    await opened(root, async (storage) => {
      const now = new Date().toISOString();
      const move = (decide: Parameters<typeof moveWork>[1]) => moveWork(storage, decide, { now });
      const work = { doneWhen: "done", after: [], now };
      wrote(storage, orin, 0);
      move((ledger) =>
        assignWork(ledger, {
          ...work,
          itemId: given,
          by: gone,
          to: by,
          parentId: turnItemId,
          title: "Write",
        }),
      );
      move((ledger) =>
        assignWork(ledger, {
          ...work,
          itemId: waiting,
          by,
          to: by,
          parentId: given,
          title: "Choose",
        }),
      );
      move((ledger) => askWork(ledger, { itemId: waiting, by, to: OWNER }));
      const asked = readWorkLedger(storage).records.get(waiting)!;
      expect(asked.with.kind).toBe("owner");
      move((ledger) => ({
        ok: true,
        itemId: given,
        events: [
          {
            type: "plan.work.changed",
            payload: {
              record: {
                ...ledger.records.get(given)!,
                revision: ledger.records.get(given)!.revision + 1,
                with: gone,
                result: { commit: null, branch: null, verdict: null, messageDigest: null },
              },
              cause: "done",
              by,
            },
          },
        ],
      }));
      // Its requester goes, and Juno, who leads, stands in: the owner's removal calls Juno.
      move((ledger) => retireParty(ledger, { party: gone, lead: by }));
      const record = readWorkLedger(storage).records.get(given)!;
      expect(record).toMatchObject({ requester: by, worker: by, with: by });
      expect(record.callRevision).toBe(record.revision);
      const input = { now, providerSessionDigest: digest(juno) };
      recordWorkCalled(storage, { itemId: given, revision: record.revision }, input);
      expect(
        (await terminalWorkContextLines(storage, session(juno), digest(juno))).join("\n"),
      ).not.toContain(waiting);
    });
  });

  it("always says how much there is, also when nothing else fits", async () => {
    const { root, juno } = await repository(22);
    await opened(root, (storage) => wrote(storage, juno, 0));
    const context = async (prompt: string) =>
      (
        await prepareTerminalPromptContext({
          root,
          provider: "claude",
          prompt,
          observationId: "tobs_workcontext",
          workspaceBinding: null,
          timing: {
            measure: async (_id, run) => run(),
            measureChild: async (_id, _parent, run) => run(),
            finalize: () => null,
          },
          workSession: { agent: Promise.resolve(session(juno)), digest: digest(juno) },
        })
      ).additionalContext;
    // Every file the prompt names takes space before the work's own lines.
    const paths = Array.from(
      { length: 40 },
      (_, index) =>
        `docs/decisions/area/${String(index).padStart(4, "0")}-${"long-name-".repeat(8)}.md`,
    );
    await mkdir(resolve(root, "docs/decisions/area"), { recursive: true });
    for (const path of paths) await writeFile(resolve(root, path), "# Decision\n");
    const who = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
    execFileSync("git", ["-C", root, "add", "."]);
    execFileSync("git", ["-C", root, ...who, "commit", "-q", "-m", "docs"]);
    const numbers = paths.map((_, index) => `ADR-${String(index).padStart(4, "0")}`).join(" ");
    const crowded = await context(`Look at ${paths.join(" ")} ${numbers}`);
    expect(crowded).toContain("Lervo work: 1 is yours (`lervo work list`).");
  });

  it("says when its own work waits for other work", async () => {
    const { root, juno, orin } = await repository(22);
    await opened(root, async (storage) => {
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
            parentId: turnItemId,
            title: "Write it",
            doneWhen: "written",
            after: [],
            now,
          }),
        { now },
      );
      expect(await terminalWorkContextLines(storage, session(juno))).toEqual([
        "Lervo work: 1 is yours (`lervo work list`).",
        `- ${turnItemId} "The owner's message 0": waits for work under it`,
      ]);
    });
  });

  it("reaches the turn of that agent's session, and no other's", async () => {
    const { root, juno, orin } = await repository(22);
    await opened(root, async (storage) => {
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
          ...(agentId === null
            ? {}
            : {
                workSession: {
                  agent: Promise.resolve(session(agentId)),
                  digest: digest(agentId),
                },
              }),
        })
      ).additionalContext;
    expect(await context(juno)).toContain("Lervo work: 1 is yours");
    for (const other of [orin, null]) {
      const text = await context(other);
      expect(text).not.toContain("Lervo work:");
      expect(text).not.toContain("Lervo plan:");
    }
  });

  it("shows the owner's delegate what the owner holds, and reads the agents only then (ADR-0768)", async () => {
    const { root, juno, orin } = await repository(22);
    await opened(root, async (storage) => {
      const now = new Date().toISOString();
      const by: WorkAgent = { kind: "agent", agentId: orin, workspaceId: CONVERSATION };
      const itemId = `pli_${"b".repeat(24)}`;
      const work = {
        itemId,
        by,
        to: by,
        parentId: null,
        title: "Pick a launch date",
        doneWhen: "picked",
      };
      const reads: string[] = [];
      const shown = async (answer: () => Promise<boolean>) => {
        const { headline, lines } = await terminalWorkOf(storage, {
          agent: Promise.resolve(session(juno)),
          digest: digest(juno),
          ownerDelegate: (agentId) => {
            reads.push(agentId);
            return answer();
          },
        });
        return headline === null ? [...lines] : [headline, ...lines];
      };
      moveWork(storage, (ledger) => assignWork(ledger, { ...work, after: [], now }), { now });
      const held =
        "Held by the owner; as the owner's delegate, take, send back, or drop each for the owner with `lervo work done <item-id>`, `lervo work return <item-id> --reason <text>`, or `lervo work drop <item-id>`:";
      await expectGuidedReturnsNameTheirWork(held, root, juno);
      // Nothing the owner holds: the agents are not read, and nothing is shown.
      expect(await shown(async () => true)).toEqual([]);
      expect(reads).toEqual([]);
      moveWork(storage, (ledger) => askWork(ledger, { itemId, by, to: OWNER }), { now });
      readWorkLedger(storage);
      // Each prompt asks it, so it reads the open records, never every record made (ADR-0826).
      const whole = vi.spyOn(LayeredMap.prototype, "entries").mockImplementation(() => {
        throw new Error("A whole read of a work ledger map.");
      });
      try {
        expect(await shown(async () => true)).toEqual([
          "Lervo work: 1 held by the owner (`lervo work list`).",
          held,
          `- ${itemId} "Pick a launch date": it asks the owner; its words were not kept on this host`,
        ]);
      } finally {
        whole.mockRestore();
      }
      expect(reads).toEqual([juno]);
      // An agent that is not the delegate is shown none of it.
      expect(await shown(async () => false)).toEqual([]);
      // Agents that do not read are said, never taken for an agent that is not the delegate.
      expect(
        await shown(async () => {
          throw new Error("the registry does not read");
        }),
      ).toEqual([
        "Lervo could not read the project's agents, so what the owner holds is not shown (owner_delegate_unreadable). `lervo work list` tries again.",
      ]);
      // The asker itself sees it as its own question, never as what the owner holds for a delegate.
      expect(
        await terminalWorkContextLines(storage, session(orin), undefined, new Map(), true),
      ).not.toContain(`- ${itemId} "Pick a launch date": it asks the owner`);
    });
  });

  it("reads no agents for what the owner holds stopped or no longer open (ADR-0768)", async () => {
    const { root, juno, orin } = await repository(22);
    await opened(root, async (storage) => {
      const now = new Date().toISOString();
      const by: WorkAgent = { kind: "agent", agentId: orin, workspaceId: CONVERSATION };
      const work = (itemId: string, title: string) => ({
        itemId,
        by,
        to: by,
        parentId: null,
        title,
        doneWhen: "done",
        after: [],
        now,
      });
      const asked = `pli_${"c".repeat(24)}`;
      const running = `pli_${"d".repeat(24)}`;
      moveWork(storage, (ledger) => assignWork(ledger, work(asked, "Ask the owner")), { now });
      moveWork(storage, (ledger) => assignWork(ledger, work(running, "Run it")), { now });
      // Orin asks the owner and drops its own question: cancelled, still with the owner.
      moveWork(storage, (ledger) => askWork(ledger, { itemId: asked, by, to: OWNER }), { now });
      moveWork(storage, (ledger) => dropWork(ledger, { itemId: asked, by, aside: false }), {
        now,
      });
      // The owner stops Orin: its open record waits for the owner, stopped.
      moveWork(storage, (ledger) => ownerStopped(ledger, by), { now });
      const records = readWorkLedger(storage).records;
      expect(records.get(asked)).toMatchObject({ state: "cancelled", with: OWNER });
      expect(records.get(running)).toMatchObject({ state: "open", with: OWNER, stopped: by });
      const reads: string[] = [];
      const { headline, lines } = await terminalWorkOf(storage, {
        agent: Promise.resolve(session(juno)),
        digest: digest(juno),
        ownerDelegate: (agentId) => {
          reads.push(agentId);
          return Promise.reject(new Error("the registry does not read"));
        },
      });
      // Neither is the owner's to take, so no turn reads the agents or says they do not read.
      expect(headline === null ? [...lines] : [headline, ...lines]).toEqual([]);
      expect(reads).toEqual([]);
    });
  });

  it("is nothing for a session that is no agent's", async () => {
    const { root, juno } = await repository(22);
    await opened(root, async (storage) => {
      backlog(storage);
      wrote(storage, juno, 0);
      expect(await terminalWorkContextLines(storage, null)).toEqual([]);
      expect(await terminalWorkContextLines(storage, session(juno, null))).toEqual([]);
    });
  });

  it("is nothing before the records are on, and says so when they cannot be read", async () => {
    const { root, juno } = await repository(21);
    await opened(root, async (storage) => {
      backlog(storage);
      expect(await terminalWorkContextLines(storage, session(juno))).toEqual([]);
      const broken = {
        ...storage,
        events: {
          ...storage.events,
          list: () => {
            throw new Error("the store does not read");
          },
        },
      } as unknown as ProjectStorage;
      expect(await terminalWorkContextLines(broken, session(juno))).toEqual([
        "Lervo could not read your work (work_unchecked). `lervo work list` tries again.",
      ]);
    });
  });

  it("tells the sender's next turn that a name called nobody, and nobody else's", async () => {
    const { root, juno, orin } = await repository(22);
    await opened(root, async (storage) => {
      const now = new Date().toISOString();
      const by: WorkAgent = { kind: "agent", agentId: juno, workspaceId: CONVERSATION };
      const said = (named: string[]) =>
        moveWork(
          storage,
          (ledger) =>
            withTurnNames({ ok: true, itemId: "", events: [] }, ledger, {
              agent: by,
              named,
              itemId: null,
              providerSessionDigest: digest(juno),
            }),
          { now },
        );
      const names = new Map([[orin, "Orin"]]);
      said([orin, "agt_gone"]);
      const notice =
        "`@Orin` and `@agt_gone` called nobody: no work links you, and a name asks nothing. Give work with `lervo work assign --message <text>`, or send it on a record with `lervo work return <item-id>`.";
      await expectGuidedReturnsNameTheirWork(notice, root, juno);
      expect(await terminalWorkContextLines(storage, session(juno), undefined, names)).toEqual([
        notice,
      ]);
      expect(await terminalWorkContextLines(storage, session(orin), undefined, names)).toEqual([]);
      // Beside the agent's own work it is said as well.
      wrote(storage, juno, 0);
      expect(await terminalWorkContextLines(storage, session(juno), undefined, names)).toEqual([
        `Lervo work: 1 is yours (\`lervo work list\`).\n${notice}`,
        `- pli_${"0".repeat(24)} "The owner's message 0": yours to do`,
      ]);
      // The end of the turn that was told clears it.
      said([]);
      expect(await terminalWorkContextLines(storage, session(juno), undefined, names)).toHaveLength(
        2,
      );
      expect(readWorkLedger(storage).unbacked.size).toBe(0);
    });
  });

  it("gives an agent its own repeats of a rule from the second step (ADR-0744)", async () => {
    const { root, juno, orin } = await repository(22);
    const now = new Date();
    const violated = (agentId: string, minutesAgo: number, quote: string): TurnJudgmentEntry => {
      const at = new Date(now.getTime() - minutesAgo * 60_000).toISOString();
      return {
        turnKey: `turn:${agentId}:${minutesAgo}`,
        at,
        updatedAt: at,
        agentId,
        sessionDigest: digest(agentId),
        turnDigest: `sha256:${minutesAgo}`,
        provider: "claude",
        judge: null,
        status: "judged",
        rules: [{ ruleId: "rule_c57d", contentHash: "sha256:r", result: "violated" }],
        violations: [
          {
            ruleId: "rule_c57d",
            kind: "message",
            index: 0,
            quote,
            judgmentDigest: "sha256:j",
            checkDigest: "sha256:c",
          },
        ],
        transcript: null,
      };
    };
    await writeTurnJudgments(
      root,
      [
        violated(juno, 30, "Reading it."),
        violated(juno, 10, "Pushing."),
        violated(orin, 5, "Done."),
      ],
      { now, waitMs: 1000 },
    );
    const context = async (agentId: string) =>
      (
        await prepareTerminalPromptContext({
          root,
          provider: "claude",
          prompt: "Continue.",
          observationId: "tobs_repeatcontext",
          workspaceBinding: null,
          timing: {
            measure: async (_id, run) => run(),
            measureChild: async (_id, _parent, run) => run(),
            finalize: () => null,
          },
          workSession: { agent: Promise.resolve(session(agentId)), digest: digest(agentId) },
        })
      ).additionalContext;
    expect(await context(juno)).toContain(
      "Lervo (ADR-0744): you broke owner rule rule_c57d in 2 turns of the last day",
    );
    // One violation is the hold's to send back; another agent's repeats are not this one's.
    expect(await context(orin)).not.toContain("ADR-0744");

    // A record that cannot be read reaches the prompt as such, not as no repeats.
    await writeFile(resolve(root, ".lervo/state/knowledge/turn-judgments.json"), "{not json");
    expect(await context(juno)).toContain(OWNER_RULE_REPEATS_UNREAD);
  });
});
