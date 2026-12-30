// ADR-1118, with the real event store, send-back record, transcript, and tool-call delivery: only the
// provider's answer is a fake, which finds a promise covered when a record's title names its work.
import { appendFile, readFile, stat, truncate, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { messageText } from "@lervo/message-catalog";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  assignWork,
  finishWork,
  TURN_PROMISE_REQUIREMENT,
  TURN_PROMISE_REQUIREMENT_ID,
  type WorkAgent,
} from "@lervo/repository-knowledge";
import {
  claimedPromises,
  judgedWords,
  lastWorkChange,
  moveWork,
  readSendBackRecord,
  sendBackTurnJudgment,
  sendBackState,
  type OwnerRuleTurnAsk,
  type RuleSendBackRecord,
  type TurnJudgmentEntry,
} from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import {
  askPromisesAgain,
  startPromiseCheck,
  type PromiseCheckPorts,
} from "../src/promise-asked-again.js";
import { sendBackWithinHook } from "../src/rule-send-back-delivery.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { parkedTerminalWorkSettled } from "../src/terminal-parked-work.js";
import { defaultTurnJudgmentStopPorts } from "../src/turn-judgment-ports.js";
import { repository, useSessionFixture } from "./agent-session-fixture.js";
import { toldBy } from "./hook-delivery-fixture.js";
import { assistant } from "./turn-judgment-fixture.js";

useSessionFixture();

/** What a denial says of a promise no check read the records of now for, with the reason. */
const unknown = (code: string) => messageText("ownerRules.promiseMayBeCovered", { code });
/** The part of that text no reason changes. */
const unknownForAnyReason = unknown("");

const CLAUDE = { provider: "claude" as const, providerSessionId: "session-1" };
const ENDED = "2026-12-29T14:38:53.000Z";
const RECOUNT = "다음 설치 직후에는 Haru가 같은 방법으로 다시 세요.";
const REPORT = "결과는 내일 아침에 알려 드릴게요.";
const MESSAGE = `늦은 훅은 8개였어요. ${RECOUNT} ${REPORT}`;
const agent = (agentId: string, workspaceId = "wsp_here"): WorkAgent => ({
  kind: "agent",
  agentId,
  workspaceId,
});
const [yuna, haru, orin] = [agent("agt_yuna"), agent("agt_haru"), agent("agt_orin")];

/** Yuna's turn that promised `quotes`, judged with the records the store holds now. */
async function promised(
  quotes: string[] = [RECOUNT],
  session: { provider: "claude" | "codex"; providerSessionId: string } = CLAUDE,
) {
  const { root } = await repository(22);
  const store = async <T>(use: (storage: ProjectStorage) => T): Promise<T> => {
    const storage = await openProjectStorage(root);
    try {
      return use(storage);
    } finally {
      await storage.close();
    }
  };
  let opened = 0;
  /** A record opened a minute after the turn ended, or later. */
  const assign = async (title: string, by = yuna, to = haru) => {
    opened += 1;
    const itemId = `pli_${String(opened).padStart(24, "0")}`;
    const now = new Date(Date.parse(ENDED) + opened * 60_000).toISOString();
    const work = { itemId, by, to, title, doneWhen: "Counted", after: [], now };
    const moved = await store((storage) =>
      moveWork(storage, (ledger) => assignWork(ledger, work), { now }),
    );
    expect(moved.ok).toBe(true);
    return itemId;
  };
  await assign("Watch the hooks");
  const path = resolve(root, "session.jsonl");
  await writeFile(path, `${assistant("m1", "기록을 볼게요.")}\n`);
  const at = (await stat(path)).size;
  await appendFile(path, `${assistant("m2", MESSAGE)}\n`);
  const end = (await stat(path)).size;
  const violation = {
    ruleId: TURN_PROMISE_REQUIREMENT_ID,
    kind: "message" as const,
    index: 0,
    quote: quotes[0]!,
    at,
    judgmentDigest: "",
    checkDigest: "",
  };
  const through = (await store(lastWorkChange))!;
  const found = judgedWords({
    source: "turn_judgment",
    turn: { key: "turn_1", part: "turn" },
    stretch: { path, start: 0, end },
    rules: [TURN_PROMISE_REQUIREMENT],
    judgment: {
      status: "judged",
      rules: [{ ruleId: TURN_PROMISE_REQUIREMENT_ID, result: "violated" }],
      violations: [violation],
      promises: quotes,
      places: { from: 0, messages: [at], actions: [], records: [] },
    },
    send: [violation],
    work: { agentId: yuna.agentId, endedAt: ENDED, through },
    words: true,
    now: new Date(ENDED),
  })!;
  const entry = { provider: session.provider, session: { id: session.providerSessionId } };
  expect(await sendBackTurnJudgment(root, entry as TurnJudgmentEntry, found)).toBe("written");
  let clock = Date.parse(ENDED) + 15 * 60_000;
  const now = () => new Date(clock);
  const asked: { quote: string; titles: string[] }[] = [];
  const covers: OwnerRuleTurnAsk = async ({ request }) => {
    const { untrustedQuote, untrustedLastMessage, untrustedOpenWork } = request as unknown as {
      untrustedQuote: string;
      untrustedLastMessage: string;
      untrustedOpenWork: { itemId: string; title: string }[];
    };
    expect(untrustedLastMessage).toBe(MESSAGE);
    const titles = untrustedOpenWork.map(({ title }) => title);
    asked.push({ quote: untrustedQuote, titles });
    const work = untrustedQuote === RECOUNT ? "Count again" : "Report";
    const record = untrustedOpenWork.find(({ title }) => title === work)?.itemId ?? null;
    return { status: "answered", value: { schemaVersion: 1, promise: true, why: work, record } };
  };
  const ports = (ask: OwnerRuleTurnAsk = covers): PromiseCheckPorts => ({
    openAsk: async () => ({ judge: { provider: "claude", model: "haiku" }, ask }),
    now,
    clock: () => 0,
  });
  return {
    root,
    path,
    assign,
    store,
    asked,
    /** The denial of the session's next tool call, or null when the call runs. */
    call: (asksPromises = true) =>
      toldBy(
        sendBackWithinHook(
          { ...session, evidenceRoot: root, transcriptPath: path, now: now(), asksPromises },
          () => true,
        ),
      ),
    check: (ask?: OwnerRuleTurnAsk) =>
      askPromisesAgain({ ...session, evidenceRoot: root, reading: claudeKnowledge }, ports(ask)),
    /** The check as the hook starts it, with a provider call that opens as `openAsk` does. */
    start: (openAsk: PromiseCheckPorts["openAsk"]) =>
      startPromiseCheck(
        Promise.resolve({ evidenceRoot: root }),
        { ...session, reading: claudeKnowledge },
        { ...ports(), openAsk },
      ),
    /** One tool call through the hook, `served` as the context server answers it, with its checks. */
    hook: async (served: boolean) => {
      let answer = "";
      const say = (text: string) => void (answer += text);
      const serve = async (text: string | Promise<string>) => say(await text);
      await answerKnowledgeHook(
        {
          event: "PreToolUse",
          providerSessionId: session.providerSessionId,
          toolName: "Bash",
          toolInput: { command: "echo one" },
          toolUseId: "toolu_1",
          workingDirectory: root,
          transcriptPath: path,
        },
        session.provider,
        { cwd: root, stdout: say, ...(served ? { answer: (text) => void serve(text) } : {}) },
        now(),
        {},
        undefined,
        ports().openAsk,
      );
      await parkedTerminalWorkSettled();
      return answer;
    },
    item: async () => (await readSendBackRecord(root, session))!.sendBacks[0]!,
    pass: (ms: number) => (clock += ms),
    now,
  };
}

describe("a promise sent back for having no record (ADR-1118)", () => {
  it("denies the next call, with no check, when its agent was brought no record since", async () => {
    const { call, check, assign, asked, item } = await promised();
    // Another agent's record brings Yuna none.
    await assign("Count again", orin, haru);
    expect(await check()).toEqual({ asked: 0 });
    const denial = await call();
    expect(denial).toContain(RECOUNT);
    expect(denial).not.toContain(unknownForAnyReason);
    expect(asked).toEqual([]);
    expect(sendBackState(await item())).toBe("pending");
    expect(await call()).toBeNull();
  });

  it("denies no call once a record opened since covers it, and says so in the counts", async () => {
    const { root, call, check, assign, asked, item, now } = await promised();
    await assign("Count again");
    expect(await call()).toBeNull();
    expect(await check()).toEqual({ asked: 1 });
    expect(asked).toEqual([{ quote: RECOUNT, titles: ["Count again"] }]);
    expect(sendBackState(await item())).toBe("covered");
    expect(await call()).toBeNull();
    expect(await check()).toEqual({ asked: 0 });
    const day = `${now().toISOString().slice(0, 10)}.jsonl`;
    const calls = await readFile(
      resolve(root, ".lervo/state/knowledge/judgment-calls", day),
      "utf8",
    );
    expect(calls).toContain('"source":"promise_check"');
  });

  it("reads a record that was opened and finished since as covering it", async () => {
    const { call, check, assign, store, item } = await promised();
    const itemId = await assign("Count again");
    const now = new Date(Date.parse(ENDED) + 5 * 60_000).toISOString();
    const result = { commit: null, branch: null, verdict: null, messageDigest: null };
    for (const by of [haru, yuna])
      await store((storage) =>
        moveWork(
          storage,
          (ledger) => finishWork(ledger, { itemId, by, turnItemId: itemId, result, now }),
          { now },
        ),
      );
    expect(await call()).toBeNull();
    await check();
    expect(sendBackState(await item())).toBe("covered");
  });

  it("denies the call after the check when no record opened since covers it", async () => {
    const { call, check, assign } = await promised();
    await assign("Something else");
    expect(await call()).toBeNull();
    expect(await check()).toEqual({ asked: 1 });
    const denial = await call();
    expect(denial).toContain(RECOUNT);
    expect(denial).not.toContain(unknownForAnyReason);
  });

  it("denies a call that can start no check at once, saying the records of now are unknown", async () => {
    const { call, assign, asked } = await promised();
    await assign("Something else");
    expect(await call(false)).toContain(unknown("check_unavailable"));
    expect(asked).toEqual([]);
  });

  it("denies such a call as judged when no record was brought", async () => {
    const { call } = await promised();
    const denial = await call(false);
    expect(denial).toContain(RECOUNT);
    expect(denial).not.toContain(unknownForAnyReason);
  });

  it("asks at most three times when a record is brought before every call", async () => {
    const { call, check, assign, asked } = await promised();
    for (const title of ["One", "Two", "Three"]) {
      await assign(title);
      expect(await call()).toBeNull();
      expect(await check()).toEqual({ asked: 1 });
    }
    expect(asked.map(({ titles }) => titles)).toEqual([["One"], ["Two"], ["Three"]]);
    await assign("Four");
    expect(await check()).toEqual({ asked: 0 });
    expect(await call()).toContain(unknown("checks_spent"));
  });

  it("asks once when two calls start the check together", async () => {
    const { check, assign, asked } = await promised();
    await assign("Something else");
    const both = await Promise.all([check(), check()]);
    expect(both.map(({ asked: count }) => count).sort()).toEqual([0, 1]);
    expect(asked).toHaveLength(1);
  });

  it("does not ask again with the records a check settled since the look had read", async () => {
    const { check, assign, asked, item } = await promised();
    const looked = (await item()).promise!.through;
    await assign("Something else");
    await check();
    const record = {
      provider: "claude" as const,
      transcriptPath: null,
      checkedTo: 0,
      sendBacks: [await item()],
    } as unknown as RuleSendBackRecord;
    const { id, promise } = await item();
    expect(claimedPromises(record, new Map([[id, looked]]), new Date()).claimed).toEqual([]);
    expect(
      claimedPromises(record, new Map([[id, promise!.through]]), new Date()).claimed,
    ).toHaveLength(1);
    expect(asked).toHaveLength(1);
  });

  it("still tells the promise of a message whose other promise got its record", async () => {
    const { call, check, assign, asked } = await promised([RECOUNT, REPORT]);
    await assign("Count again");
    expect(await call()).toBeNull();
    await check();
    expect(asked.map(({ quote }) => quote)).toEqual([RECOUNT, REPORT]);
    const denial = await call();
    expect(denial).toContain(`Your words: "${REPORT}".`);
    expect(denial).not.toContain(RECOUNT);
  });

  it("still tells every promise left when one of three got its record", async () => {
    const third = "늦은 훅은 8개였어요.";
    const { call, check, assign } = await promised([RECOUNT, REPORT, third]);
    await assign("Count again");
    expect(await call()).toBeNull();
    await check();
    expect(await call()).toContain(`Your words: "${REPORT}", "${third}".`);
  });

  it("names every promise it denies a call for", async () => {
    const { call } = await promised([RECOUNT, REPORT]);
    expect(await call()).toContain(`Your words: "${RECOUNT}", "${REPORT}".`);
  });

  it("tells it, saying the records of now are unknown, when the check gives no answer", async () => {
    const { call, check, assign } = await promised();
    await assign("Count again");
    expect(await call()).toBeNull();
    await check(async () => ({ status: "failed", reason: "timeout" }));
    expect(await call()).toContain(unknown("check_unanswered"));
  });

  it("reads the promising message from its place, however much the turn wrote after it", async () => {
    const { path, call, check, assign, asked, item } = await promised();
    await assign("Count again");
    await appendFile(path, `${assistant("m3", "다음 일을 볼게요.")}\n`);
    // Longer than the last 64 MiB a turn's judgment reads: the rest is a hole in the file.
    await truncate(path, 70 * 1024 * 1024);
    expect(await check()).toEqual({ asked: 1 });
    expect(asked).toEqual([{ quote: RECOUNT, titles: ["Count again"] }]);
    expect(sendBackState(await item())).toBe("covered");
    expect(await call()).toBeNull();
  });

  it("tells it with the reason when the message cannot be read again", async () => {
    const gone = await promised();
    await gone.assign("Count again");
    await writeFile(gone.path, `${assistant("m9", "x".repeat(4_000))}\n`);
    await gone.check();
    expect(await gone.call()).toContain(unknown("message_not_shown"));
    const cut = await promised();
    await cut.assign("Count again");
    await truncate(cut.path, 1);
    await cut.check();
    expect(await cut.call()).toContain(unknown("transcript_unreadable"));
  });

  it("tells it at once when the check stops on an error, and names the error's code", async () => {
    const { check, assign, call, start } = await promised();
    await assign("Count again");
    const stopped = async () => {
      throw Object.assign(new Error("no provider"), { code: "provider_unavailable" });
    };
    expect(await start(stopped)).toEqual({ failed: "provider_unavailable" });
    expect(await check()).toEqual({ asked: 0 });
    expect(await call()).toContain(unknown("check_failed"));
  });

  it("asks once while a check runs, and tells it as unknown when that check never ends", async () => {
    const { call, check, assign, asked, pass } = await promised();
    await assign("Count again");
    let started!: () => void;
    const running = new Promise<void>((done) => (started = done));
    void check(() => {
      started();
      return new Promise(() => undefined);
    });
    await running;
    expect(await call()).toBeNull();
    expect(await check()).toEqual({ asked: 0 });
    expect(asked).toEqual([]);
    pass(121_000);
    expect(await call()).toContain(unknown("check_unfinished"));
  });
});

describe("a promise at a tool call's hook (ADR-1118)", () => {
  it("lets a call the context server answers run, and asks the promise after it", async () => {
    const turn = await promised();
    await turn.assign("Something else");
    expect(await turn.hook(true)).not.toContain(RECOUNT);
    expect(await turn.hook(true)).toContain(RECOUNT);
    expect(turn.asked).toEqual([{ quote: RECOUNT, titles: ["Something else"] }]);
  });

  it("denies a call the hook answers itself, which starts no check", async () => {
    const turn = await promised();
    await turn.assign("Something else");
    expect(await turn.hook(false)).toContain(unknown("check_unavailable"));
    expect(turn.asked).toEqual([]);
  });

  it("denies a call of a provider whose messages Lervo does not read", async () => {
    const turn = await promised([RECOUNT], { provider: "codex", providerSessionId: "session-1" });
    await turn.assign("Something else");
    expect(await turn.hook(true)).toContain(unknown("check_unavailable"));
    expect(turn.asked).toEqual([]);
  });
});

describe("the records a Stop judges a promise with (ADR-1118)", () => {
  it("holds the agent's records of every conversation, each once, then other agents', and marks both", async () => {
    const { root, assign, store } = await promised();
    await assign("Count again", agent("agt_yuna", "wsp_elsewhere"), haru);
    await assign("Not hers", orin, haru);
    const read = await defaultTurnJudgmentStopPorts.openWork(
      root,
      { agentId: yuna.agentId, conversationId: "wsp_here" },
      null,
    );
    expect(
      read!.records.map(({ title, elsewhere, others, state, changedAt }) => ({
        title,
        elsewhere,
        others,
        state,
        dated: typeof changedAt === "string",
      })),
    ).toEqual([
      { title: "Watch the hooks", state: expect.any(String), dated: true },
      { title: "Count again", elsewhere: true, state: `given to ${haru.agentId}`, dated: true },
      {
        title: "Not hers",
        elsewhere: true,
        others: true,
        state: `held by ${haru.agentId}`,
        dated: true,
      },
    ]);
    expect(read!.through).toBe(await store(lastWorkChange));
  });
});
