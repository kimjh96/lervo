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
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { workChangeBeforeTool, type WorkChangeLines } from "../src/terminal-work-change.js";
import { terminalWorkContext } from "../src/terminal-work-context.js";
import { questionEnded } from "../src/work-answer-words.js";
import { readWorkAttention } from "../src/work-attention.js";
import { keepTurnsHeldForMemory } from "../src/turns-held-for-memory.js";
import { workAttentionItems } from "../src/work-attention-items.js";
import { runWorkCommand } from "../src/work-command.js";
import { questionAsked } from "../src/work-question-words.js";
import { readWorkWords } from "../src/work-words-store.js";
import { withLearned } from "./work-learned-fixture.js";
import { withOrigin } from "./work-origin-fixture.js";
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

/**
 * Runs before each record's words are kept, once set: a tool call of the asker's that comes while
 * an answer is being kept (Orin, #1505), or a change somebody makes meanwhile.
 */
const keeping = vi.hoisted(() => ({
  probe: null as
    | ((
        itemIds: readonly string[],
        revision: (itemId: string) => number | undefined,
      ) => Promise<void>)
    | null,
}));
vi.mock("../src/work-words-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/work-words-store.js")>();
  return {
    ...actual,
    keepWorkWords: async (...args: Parameters<typeof actual.keepWorkWords>) => {
      const [itemIds, exchange] = args;
      const ids = [...itemIds];
      await keeping.probe?.(ids, (itemId) => exchange(itemId)?.revision);
      return actual.keepWorkWords(ids, exchange, args[2]);
    },
  };
});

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
  const store = async <T>(use: (storage: ProjectStorage) => T | Promise<T>): Promise<T> => {
    const storage = await openProjectStorage(root);
    try {
      return await use(storage);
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
    root,
    yuna: juno,
    eren: orin,
    mira,
    commit,
    move,
    store,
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
        [...(await withOrigin(withLearned(args), root, caller(agentId))), "--json"],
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
    // Asked again with the same title, it is the one already open.
    const args = ["ask", "--to", "owner", "--title", "A or B?"];
    const first = await at.run(at.mira, ...args);
    expect((await at.ledger()).records.get(first.itemId!)).toMatchObject({
      title: "A or B?",
      doneWhen: "The owner answers.",
      parentId: work,
    });
    expect((await at.run(at.mira, ...args)).itemId).toBe(first.itemId);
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

/**
 * pli_d1c21572: on 2026-12-08 Yuna answered Sena's question pli_bc978ee6 at 05:03:57 while another
 * turn of Sena's ran; the answer's words came only with the call after that turn, and the turn
 * read its record as plain work and asked the owner again (pli_cc0a757e at 05:12:36). Here the
 * answer comes before the asker's turn ends, and that turn reads it at once.
 */
describe("an answer given while its asker's turn runs (pli_d1c21572)", () => {
  async function askedAndTurning() {
    const at = await team();
    const root = await at.owner(at.yuna);
    const work = (
      await at.run(
        at.yuna,
        "assign",
        "--to",
        at.mira,
        ...words("Publish the patch"),
        "--parent",
        root,
      )
    ).itemId!;
    await at.end(at.yuna, root);
    expect(await at.begin(at.mira)).toBe(work);
    expect((await at.run(at.mira, "ask", "--question", "Publish now?")).code).toBe("ok");
    await at.end(at.mira, work);
    expect(await at.begin(at.yuna)).toBe(work);
    // The owner writes to Mira: that turn runs while Yuna answers.
    const turn = await at.owner(at.mira);
    return { at, work, turn };
  }

  const text = async (root: string, agentId: string, ...args: string[]) => {
    const session = io(root);
    const code = await runWorkCommand(args, session.value, caller(agentId));
    return { code, stdout: session.stdout.join(""), stderr: session.stderr.join("") };
  };

  it("refuses an answer without its words, and changes nothing", async () => {
    const { at, work } = await askedAndTurning();
    expect((await at.run(at.yuna, "return", work)).code).toBe("work_usage");
    expect((await at.ledger()).records.get(work)).toMatchObject({
      question: true,
      with: party(at.yuna),
    });
    // Only an answer takes the words: the asker taking its own question back does not.
    expect((await at.run(at.mira, "return", work, "--answer", "Never mind.")).code).toBe(
      "work_usage",
    );
  });

  // pli_28b7e9eb: replays pli_3334b856. Haru gave work to its own other conversation, which asked
  // back on the record; `return --answer` from the first conversation was refused as no answer.
  it("is given by another conversation of the asker that the question was asked of", async () => {
    const at = await team();
    const main = party(at.yuna);
    const other: WorkAgent = { ...main, workspaceId: `wsp_${"e".repeat(24)}` };
    const work = `pli_${"3334b856".padEnd(24, "0")}`;
    await at.move((current) =>
      assignWork(current, {
        itemId: work,
        by: main,
        to: other,
        title: "Free the release branch",
        doneWhen: "Both pushes go through",
        after: [],
        now: new Date().toISOString(),
      }),
    );
    await at.move((current) => askWork(current, { itemId: work, by: other }));
    expect((await at.ledger()).records.get(work)).toMatchObject({ question: true, with: main });
    const answer = "The local branch is deleted.\nPush again.";
    expect((await at.run(at.yuna, "return", work, "--answer", answer)).code).toBe("ok");
    const ledger = await at.ledger();
    expect(ledger.records.get(work)).toMatchObject({ question: false, with: other });
    // The asking conversation reads the answer, with its words, wherever it reads the record.
    expect(await questionEnded(ledger, { itemId: work })).toMatchObject({
      how: "answered",
      by: main,
      words: answer,
    });
  });

  /** The asker's pre-tool hook, told into its own file. */
  /** What the asker reads: the lines, kept as told once their answer is out. */
  const readByAsker = async (lines: WorkChangeLines | null) => {
    await lines?.shown();
    return lines?.text ?? null;
  };
  const askerHook = async (root: string, agentId: string) => {
    const told = resolve(await mkdtemp(resolve(tmpdir(), "lervo-told-")), "told.json");
    return () =>
      workChangeBeforeTool({
        evidenceRoot: root,
        provider: "claude",
        providerSessionId: sessionOf(agentId),
        agent: { agentId, conversationId: CONVERSATION },
        toldPath: told,
        now: new Date(),
      }).then(readByAsker);
  };
  const probing = (probe: NonNullable<typeof keeping.probe>) => {
    keeping.probe = probe;
    onTestFinished(() => {
      keeping.probe = null;
    });
  };

  it("is read by the asker's running turn at its next tool call, and in its list", async () => {
    const { at, work } = await askedAndTurning();
    const answer = "Publish after #1494 lands.\nThen tag it.";
    expect((await at.run(at.yuna, "return", work, "--answer", answer)).code).toBe("ok");
    expect((await at.ledger()).records.get(work)).toMatchObject({
      question: false,
      with: party(at.mira),
    });
    const said = `${at.yuna} answered your question:\n  Publish after #1494 lands.\n  Then tag it.`;
    const told = resolve(await mkdtemp(resolve(tmpdir(), "lervo-told-")), "told.json");
    const hook = () =>
      workChangeBeforeTool({
        evidenceRoot: at.root,
        provider: "claude",
        providerSessionId: sessionOf(at.mira),
        agent: { agentId: at.mira, conversationId: CONVERSATION },
        toldPath: told,
        now: new Date(),
      }).then(readByAsker);
    const line = await hook();
    expect(line).toContain(work);
    expect(line).toContain(said);
    // Told once; the list still says it while the record waits for the asker.
    expect(await hook()).toBeNull();
    const list = await text(at.root, at.mira, "list");
    expect(list.stdout).toContain(said);
    const json = JSON.parse((await text(at.root, at.mira, "list", "--json")).stdout);
    expect(json.answers).toEqual([
      expect.objectContaining({ itemId: work, how: "answered", words: answer }),
    ]);
  });
  // Orin, #1505: the words were kept after the move was written, and a tool call of the asker's in
  // between said the answer without them, once, and never again.
  it("is never said without its words to a tool call that comes while they are kept", async () => {
    const { at, work } = await askedAndTurning();
    const hook = await askerHook(at.root, at.mira);
    await hook();
    const during: (string | null)[] = [];
    probing(async () => {
      during.push(await hook());
    });
    const answer = "Publish after #1494 lands.";
    expect((await at.run(at.yuna, "return", work, "--answer", answer)).code).toBe("ok");
    // Kept before the move is written: that call sees no change yet, and the next one the answer.
    expect(during).toEqual([null]);
    const line = await hook();
    expect(line).toContain(`${at.yuna} answered your question:\n  ${answer}`);
    expect(line).not.toContain("not kept");
  });

  // The answer the owner's delegate gives also makes the record the question asks about its asker's
  // move. When that record changes between the read and the write, the move starts over, and its
  // words are kept again at the revision the write leaves it, never only at the one first planned.
  it("keeps its words at the revisions the move writes when another record changed meanwhile", async () => {
    const at = await team();
    const root = await at.owner(at.yuna);
    const work = (
      await at.run(
        at.yuna,
        "assign",
        "--to",
        at.mira,
        ...words("Publish the patch"),
        "--parent",
        root,
      )
    ).itemId!;
    await at.end(at.yuna, root);
    expect(await at.begin(at.mira)).toBe(work);
    const asked = await at.run(at.mira, "ask", "--to", "owner", "--title", "Publish now?");
    expect(asked.code).toBe("ok");
    const question = asked.itemId!;
    await at.end(at.mira, work);
    const hired = io(at.root);
    await runAgentCommand(["hire", "--role", "product-owner", "--write", "--json"], hired.value);
    const delegate = (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
    await launchSession(delegate);
    const kept: (number | undefined)[] = [];
    probing(async (_itemIds, revision) => {
      kept.push(revision(work));
      if (kept.length > 1) return;
      // Somebody changes the record the question asks about while the answer is kept.
      await at.move((current) => {
        const record = current.records.get(work)!;
        const changed = { ...record, revision: record.revision + 1, urgent: true };
        return {
          ok: true,
          itemId: work,
          events: [
            {
              type: "plan.work.changed",
              payload: { record: changed, cause: "up", by: party(at.yuna) },
            },
          ],
        };
      });
    });
    const answer = "Publish after #1494 lands.";
    expect((await at.run(delegate, "return", question, "--answer", answer)).code).toBe("ok");
    const written = (await at.ledger()).records.get(work)!.revision;
    expect(kept).toEqual([written - 1, written]);
    const exchanges = await readWorkWords(work);
    expect(exchanges.filter((exchange) => exchange.answer === true).at(-1)).toMatchObject({
      revision: written,
      text: answer,
    });
  });

  // Orin, #1505 (H1): the answer to the record the asker's turn is for is read on the hook's path,
  // not handed to the line by a test.
  it("is said with its words on the record the asker's turn is for", async () => {
    const at = await team();
    const root = await at.owner(at.yuna);
    const work = (
      await at.run(
        at.yuna,
        "assign",
        "--to",
        at.mira,
        ...words("Publish the patch"),
        "--parent",
        root,
      )
    ).itemId!;
    await at.end(at.yuna, root);
    expect(await at.begin(at.mira)).toBe(work);
    // Mira asks Yuna and works on while Yuna answers.
    expect((await at.run(at.mira, "ask", "--to", at.yuna, "--question", "Publish now?")).code).toBe(
      "ok",
    );
    const hook = await askerHook(at.root, at.mira);
    await hook();
    const answer = "Publish after #1494 lands.";
    expect((await at.run(at.yuna, "return", work, "--answer", answer)).code).toBe("ok");
    const line = await hook();
    expect(line).toContain("Lervo work changed while you work on it");
    expect(line).toContain(`${at.yuna} answered your question:\n  ${answer}`);
  });
});

/**
 * pli_eb6c143a: on 2026-12-24 at 01:03 Eren typed `lervo work ask` alone to read its usage. The work
 * of the turn went to its requester as a question, and nothing on the record said what was asked.
 */
describe("a question and its words (pli_eb6c143a)", () => {
  const list = async (root: string, agentId: string, ...args: string[]) => {
    const session = io(root);
    expect(await runWorkCommand(["list", ...args], session.value, caller(agentId))).toBe(0);
    return session.stdout.join("");
  };

  async function working() {
    const at = await team();
    const root = await at.owner(at.yuna);
    const given = await at.run(
      at.yuna,
      ...["assign", "--to", at.mira, ...words("Publish the patch"), "--parent", root],
    );
    await at.end(at.yuna, root);
    expect(await at.begin(at.mira)).toBe(given.itemId);
    return { at, work: given.itemId! };
  }

  it.each([
    [[], "--question"],
    [["--question", "  "], "--question"],
    [["--to", "owner"], "--question"],
    [["--to", "owner", "--question", "A or B?"], "--title"],
  ])("asks nothing with %j, says what is missing, and leaves the record", async (args, missing) => {
    const { at, work } = await working();
    const before = await at.ledger();
    const session = io(at.root);
    const code = await runWorkCommand(["ask", ...args], session.value, caller(at.mira));
    expect(code).toBe(1);
    const [refusal] = session.stderr.join("").split("\n");
    expect(refusal).toContain(missing);
    expect(refusal).not.toContain("Unknown option");
    const after = await at.ledger();
    expect(after.records.get(work)).toEqual(before.records.get(work));
    expect(after.changes).toBe(before.changes);
    expect((await at.run(at.mira, "ask", ...args)).code).toBe("work_usage");
  });

  it("is read by the asked agent in its list and at the start of its turn", async () => {
    const { at, work } = await working();
    const question = "Publish before #1494 lands?\nIt needs a day.";
    expect((await at.run(at.mira, "ask", "--question", question)).code).toBe("ok");
    const said = `a question to answer, from ${at.mira}:\n  Publish before #1494 lands?\n  It needs a day.`;
    expect(await list(at.root, at.yuna)).toContain(said);
    expect(JSON.parse(await list(at.root, at.yuna, "--json")).questions).toEqual([
      { itemId: work, by: party(at.mira), words: question },
    ]);
    const context = await at.store((storage) =>
      terminalWorkContext(storage, { agentId: at.yuna, conversationId: CONVERSATION }),
    );
    expect(context.lines.join("\n")).toContain("Publish before #1494 lands?");
  });

  it("never reads an earlier question as the one asked now", async () => {
    const { at, work } = await working();
    expect((await at.run(at.mira, "ask", "--question", "First?")).code).toBe("ok");
    expect((await at.run(at.yuna, "return", work, "--answer", "Yes.")).code).toBe("ok");
    // An older CLI, or a write that failed, keeps no words of the second question.
    await at.move((current) =>
      askWork(current, { itemId: work, by: party(at.mira), changedFiles: true }),
    );
    const said = await list(at.root, at.yuna);
    expect(said).not.toContain("First?");
    expect(said).toContain("its words were not kept on this host");
  });

  it("says nothing more of a question record whose title is the whole question", async () => {
    const { at } = await working();
    const args = ["ask", "--to", "owner", "--title", "A or B?"];
    const { itemId } = await at.run(at.mira, ...args);
    const [ledger, words] = [await at.ledger(), await readWorkWords(itemId!)];
    const record = ledger.records.get(itemId!)!;
    expect(words).toMatchObject([{ question: true, text: "A or B?" }]);
    expect(questionAsked(ledger, record, words)).toBeNull();
    expect(questionAsked(ledger, record, [])).toBeNull();
  });

  it("tells the asker when its words could not be kept, and still asks", async () => {
    const { at, work } = await working();
    keeping.probe = () => Promise.reject(new Error("disk full"));
    onTestFinished(() => {
      keeping.probe = null;
    });
    const session = io(at.root);
    const args = ["ask", "--question", "Publish now?"];
    expect(await runWorkCommand(args, session.value, caller(at.mira))).toBe(0);
    expect(session.stdout.join("")).toContain("were not kept");
    expect(session.stdout.join("")).toContain("disk full");
    expect((await at.ledger()).records.get(work)).toMatchObject({ question: true });
  });

  it("keeps a passed-on question's title, which the record itself does not take", async () => {
    const { at, work } = await working();
    expect((await at.run(at.mira, "ask", "--question", "First?")).code).toBe("ok");
    expect(await at.begin(at.yuna)).toBe(work);
    const passed = ["ask", "--to", "owner", "--title", "Publish now?", "--question", "It is late."];
    expect((await at.run(at.yuna, ...passed)).itemId).toBe(work);
    const kept = (await readWorkWords(work)).filter(({ question }) => question === true);
    expect(kept.map(({ text }) => text)).toEqual(["First?", "Publish now?\nIt is late."]);
  });

  /** The owner's list as the attention report reads it, and as `lervo application attention` says it. */
  const ownersList = async (at: Awaited<ReturnType<typeof team>>) => {
    const attention = await at.store((storage) => readWorkAttention(storage, at.root, new Date()));
    return workAttentionItems(attention).filter((item) => item.kind === "work_for_owner");
  };

  it("says why work waits when its turn is held for memory, instead of that nobody starts it", async () => {
    const at = await team();
    const root = await at.owner(at.yuna);
    const { itemId } = await at.run(
      at.yuna,
      ...["assign", "--to", at.mira, ...words("Publish the patch"), "--parent", root],
    );
    const later = new Date(Date.now() + 3_600_000);
    const heldPath = resolve(at.root, "held.json");
    const list = async () =>
      workAttentionItems(
        await at.store((storage) =>
          readWorkAttention(
            storage,
            at.root,
            later,
            undefined,
            undefined,
            undefined,
            undefined,
            heldPath,
          ),
        ),
      ).filter((item) => "workItemId" in item || item.kind === "turns_wait_for_memory");
    expect(await list()).toMatchObject([{ workItemId: itemId, reason: "waiting" }]);
    const turn = { root: at.root, itemId: itemId!, revision: 1, agentId: at.mira };
    const readAt = later.toISOString();
    await keepTurnsHeldForMemory(heldPath, {
      level: "critical",
      readAt,
      turns: [{ ...turn, workspaceId: "wsp_room", reason: "critical", since: readAt }],
    });
    expect(await list()).toMatchObject([
      {
        kind: "turns_wait_for_memory",
        turns: [{ workItemId: itemId, title: "Publish the patch" }],
      },
    ]);
  });

  it("keeps new words of a question asked again, on the question that is open", async () => {
    const { at } = await working();
    const ask = ["ask", "--to", "owner", "--title", "A or B?"];
    const { itemId } = await at.run(at.mira, ...ask);
    const more = [...ask, "--question", "B needs a paid key; A is free."];
    const session = io(at.root);
    expect(await runWorkCommand(more, session.value, caller(at.mira))).toBe(0);
    expect(session.stdout.join("")).toContain(`Updated the open question ${itemId}`);
    const ledger = await at.ledger();
    expect([...ledger.questions]).toEqual([itemId]);
    const asked = () => readWorkWords(itemId!);
    expect(questionAsked(ledger, ledger.records.get(itemId!)!, await asked())).toMatchObject({
      words: "B needs a paid key; A is free.",
    });
    expect(await ownersList(at)).toMatchObject([
      { workItemId: itemId, question: { words: "B needs a paid key; A is free." } },
    ]);
    // The same words, or the title alone, say nothing new, so nothing is written.
    for (const again of [more, ask]) {
      const same = io(at.root);
      expect(await runWorkCommand(again, same.value, caller(at.mira))).toBe(0);
      expect(same.stdout.join("")).toContain("already open; no second one was made");
    }
    expect((await at.ledger()).changes).toBe(ledger.changes);
    // What ends the question is taken from the newest ask too.
    await at.run(at.mira, ...ask, "--done-when", "The owner names one");
    expect((await at.ledger()).records.get(itemId!)).toMatchObject({
      doneWhen: "The owner names one",
    });
    expect(await ownersList(at)).toMatchObject([
      { question: { words: "B needs a paid key; A is free." } },
    ]);
  });

  it("shows the owner what a record asks when its own title says nothing of it", async () => {
    const { at, work } = await working();
    expect((await at.run(at.mira, "ask", "--question", "First?")).code).toBe("ok");
    expect((await at.run(at.yuna, "return", work, "--answer", "Yes.")).code).toBe("ok");
    // Yuna was asked before and nothing is new, so this goes to the owner by itself.
    expect((await at.run(at.mira, "ask", "--question", "Second: pay for the key?")).code).toBe(
      "ok",
    );
    expect(await ownersList(at)).toMatchObject([
      {
        workItemId: work,
        title: "Publish the patch",
        reason: "question",
        question: { words: "Second: pay for the key?" },
      },
    ]);
  });

  it("shows the owner a question an agent above passes on without a title", async () => {
    const { at, work } = await working();
    expect((await at.run(at.mira, "ask", "--question", "First?")).code).toBe("ok");
    expect(await at.begin(at.yuna)).toBe(work);
    const passed = ["ask", "--to", "owner", "--question", "Pay for the key?"];
    expect((await at.run(at.yuna, ...passed)).itemId).toBe(work);
    expect(await ownersList(at)).toMatchObject([
      { workItemId: work, question: { words: "Pay for the key?" } },
    ]);
  });
});
