import { afterEach, describe, expect, it } from "vitest";

import {
  TURN_PROMISE_REQUIREMENT,
  TURN_PROMISE_REQUIREMENT_ID,
  type OwnerRuleTurnEvidence,
} from "@lervo/repository-knowledge";
import {
  readTurnJudgments,
  writeTurnJudgments,
  type OwnerRuleTurnAsk,
} from "@lervo/repository-knowledge-runtime";

import { turnJudgmentAtReenteredStop } from "../src/turn-judgment-after-hold.js";
import { turnJudgmentAtStop } from "../src/turn-judgment-stop.js";
import { assistant, now, record, removeRoots, RULE, setUp } from "./turn-judgment-fixture.js";

afterEach(removeRoots);

// Yuna's last message at 2026-12-06T16:41:43Z, word for word. It named pli_c7d61ea2 as its next
// step, so the next-step check of ADR-0731 let it end, and it promised to add the concurrent-write
// check to Juno's acceptance tests, which that record's title and done-when leave out, as the
// message itself says. Yuna gave the promise its record only at 16:50Z (pli_b93b6f56).
const PROGRESS = "Juno의 기록 제목과 완료 조건을 확인할게요.";
const LAST_MESSAGE = `"동시 쓰기"를 물으신 걸로 이해했어요. 그 부분은 만들어서 설치까지 끝났어요. 하지만 실제로 잘 동작하는지는 아직 확인하지 않았어요.

- **무엇을 하나:** 한 agent의 세션 여러 개가 같은 주제의 기억을 동시에 쓰면, 어느 한쪽이 덮어써지지 않게 해요. 두 글을 함께 남기고, 그 agent가 다음에 쓸 때 하나로 합쳐요. #1243에서 했어요.
- **설치:** #1243의 merge 커밋(\`b8b4e1d1f\`)이 지금 설치된 CLI 0.90.0에 들어 있는 걸 확인했어요.
- **아직 안 된 것:** 실제로 두 세션이 동시에 쓴 경우가 생겼고, 그게 제대로 합쳐졌는지는 확인하지 않았어요. 기억 개편 전체도 아직 끝나지 않았어요.

**기억 개편에서 남은 것 (Juno, pli_c7d61ea2)**
- 기억 증가 감시 1단계(#1279): 리뷰 중이에요.
- 예전 노트 제거
- CI에서 돌리는 6개월 시뮬레이션
- 기억 사용 보고 명령
- 수락 시험
  - 하던 일 도중에 압축 5번, 재시작 5번을 해서 이어 가는지 봐요.
  - 설치 1주 뒤와 4주 뒤에 이어 가는지 봐요.

동시 쓰기가 실제로 맞게 합쳐지는지도 이번 수락 시험에서 같이 확인하도록 Juno에게 넣을게요. 지금 기록의 완료 조건에는 그게 빠져 있어서예요.

다음 단계: Juno가 남은 부분과 수락 시험 결과를 가져오면 보고해요(pli_c7d61ea2).`;
const PROMISE =
  "동시 쓰기가 실제로 맞게 합쳐지는지도 이번 수락 시험에서 같이 확인하도록 Juno에게 넣을게요.";

/** pli_c7d61ea2 as Yuna gave it to Juno at 16:35:23Z, the record the message named. */
const MEMORY_WORK = {
  itemId: "pli_c7d61ea262a61c158e5f4250",
  title:
    "Resume ADR-0726 agent memory (set aside 09:54Z for tokens, now cut by the context budget): finish growth stage 1 #1279, notes removal (decision 6), CI simulation, memory report, then the owner's acceptance tests",
  doneWhen:
    "Each part merged; acceptance: compaction 5/5 and restart 4/5 continue the step unaided, two or more agents, transcripts at 1 and 4 weeks after install",
  state: "given to agt_388738b43249642ffb233d54",
};
/** pli_b93b6f56, the record Yuna gave the promise at 16:50Z. */
const CONCURRENT_WRITE_WORK = {
  itemId: "pli_b93b6f56b913ece5e7996077",
  title:
    "Add to the memory acceptance tests: two live sessions of one agent write the same subject at once (#1243); show both texts kept, then merged on the next write, with nothing lost",
  doneWhen:
    "A real two-session run on this Mac recorded in the acceptance report, with the unmerged version and its merge named",
  state: "given to agt_388738b43249642ffb233d54",
};

interface JudgmentRequest {
  untrustedRules: { position: number; text: string }[];
  untrustedTurn: {
    messages: { position: number; text: string }[];
    openWork: OwnerRuleTurnEvidence["openWork"];
  };
}

/**
 * A stand-in for the judging model, which reads meaning; this one reads only whether a record of
 * the turn's open work is for the concurrent-write check. It keeps the owner rule, names
 * `quote` in message `at` (the last by default) while no record covers it, and its check agrees
 * when the records the check reads leave the promise out too.
 */
function promiseJudge(
  calls: { stage: string; request: unknown }[],
  options: { at?: number; quote?: string } = {},
): OwnerRuleTurnAsk {
  const covered = (openWork: OwnerRuleTurnEvidence["openWork"]) =>
    openWork.some((work) => work.title.includes("two live sessions"));
  return async ({ stage, request }) => {
    calls.push({ stage, request });
    if (stage === "check") {
      const { untrustedOpenWork } = request as unknown as {
        untrustedOpenWork: OwnerRuleTurnEvidence["openWork"];
      };
      return {
        status: "answered",
        value: {
          schemaVersion: 1,
          verdict: covered(untrustedOpenWork) ? "no_violation" : "violation",
        },
      };
    }
    const { untrustedRules, untrustedTurn } = request as unknown as JudgmentRequest;
    const promise = untrustedRules.findIndex((rule) => rule.text === TURN_PROMISE_REQUIREMENT.text);
    const owner = untrustedRules.flatMap((rule) =>
      rule.position === promise ? [] : [rule.position],
    );
    const broken = promise !== -1 && !covered(untrustedTurn.openWork);
    const at = options.at ?? untrustedTurn.messages.length - 1;
    return {
      status: "answered",
      value: {
        schemaVersion: 1,
        kept: broken || promise === -1 ? owner : [...owner, promise],
        notJudgeable: [],
        violated: broken
          ? [
              {
                rule: promise,
                violations: [{ kind: "message", index: at, quote: options.quote ?? PROMISE }],
              },
            ]
          : [],
      },
    };
  };
}

async function yunaTurn(options: {
  openWork?: Parameters<typeof setUp>[0]["openWork"];
  at?: number;
  quote?: string;
}) {
  const calls: { stage: string; request: unknown }[] = [];
  const fixture = await setUp({
    lines: [assistant("m1", PROGRESS), assistant("m2", LAST_MESSAGE)],
    lastAssistantMessage: LAST_MESSAGE,
    ask: promiseJudge(calls, options),
    openWork: options.openWork ?? (async () => [MEMORY_WORK]),
  });
  return { ...fixture, calls };
}

describe("a promise in the last message with no open record (ADR-0747)", () => {
  it("holds Yuna's 16:41Z turn once, quoting the promise its named record left out", async () => {
    const { root, ports, input, calls } = await yunaTurn({});
    const reason = await turnJudgmentAtStop(input, ports);
    expect(calls.map((call) => call.stage)).toEqual(["judge", "check"]);
    // The judgment reads the record's done-when, and the check reads the same records.
    const judged = calls[0]!.request as JudgmentRequest;
    expect(judged.untrustedRules.map((rule) => rule.text)).toEqual([
      RULE.text,
      TURN_PROMISE_REQUIREMENT.text,
    ]);
    expect(judged.untrustedTurn.openWork).toEqual([MEMORY_WORK]);
    expect(calls[1]!.request).toMatchObject({
      task: "turn_promise_check",
      untrustedLastMessage: LAST_MESSAGE,
      untrustedQuote: PROMISE,
      untrustedOpenWork: [MEMORY_WORK],
    });
    expect(reason).toContain("it broke Lervo's promise requirement it was given.");
    expect(reason).toContain(TURN_PROMISE_REQUIREMENT.text);
    expect(reason).toContain(`In your message 2 of this turn: "${PROMISE}"`);
    expect(reason).toContain("lervo work assign --to <agent ID>");
    const [entry] = await record(root);
    expect(entry).toMatchObject({
      status: "judged",
      held: true,
      rules: [
        { ruleId: RULE.ruleId, result: "kept" },
        {
          ruleId: TURN_PROMISE_REQUIREMENT_ID,
          contentHash: TURN_PROMISE_REQUIREMENT.contentHash,
          result: "violated",
        },
      ],
      violations: [
        { ruleId: TURN_PROMISE_REQUIREMENT_ID, kind: "message", index: 1, quote: PROMISE },
      ],
    });
  });

  it("lets the second Stop end the turn once the promise has its record", async () => {
    let openWork = [MEMORY_WORK];
    const { root, ports, input, transcript, closeMarker } = await yunaTurn({
      openWork: async () => openWork,
    });
    expect(await turnJudgmentAtStop(input, ports)).not.toBeNull();
    closeMarker();
    // As Yuna did at 16:50Z: the promise gets its record, and the message says it again with it.
    openWork = [MEMORY_WORK, CONCURRENT_WRITE_WORK];
    const corrected = `${PROMISE} 기록으로 걸었어요(pli_b93b6f56).`;
    transcript.lines.push(assistant("m3", corrected));
    await turnJudgmentAtReenteredStop({ ...input, lastAssistantMessage: corrected }, ports);
    const [entry] = await record(root);
    expect(entry).toMatchObject({ held: true, afterHold: { status: "judged", violations: [] } });
  });

  it("judges the promise of an earlier turn the hold named, and records it put right", async () => {
    // Yuna's 16:41Z turn whose judgment did not finish, then a later turn of hers whose first
    // Stop judges it with its own and holds for its promise.
    const earlier = await yunaTurn({});
    earlier.ports.openAsk = async () => ({
      judge: { provider: "claude", model: "haiku" },
      ask: async () => ({ status: "failed", reason: "timeout" }),
    });
    await turnJudgmentAtStop(earlier.input, earlier.ports);
    let openWork = [MEMORY_WORK];
    const calls: { stage: string; request: unknown }[] = [];
    const held = await setUp({
      lines: [assistant("m4", "확인했어요.")],
      ask: promiseJudge(calls),
      openWork: async () => openWork,
      contextEventId: "evt_turn000002",
    });
    const later = new Date(now.getTime() + 60_000);
    held.ports.now = () => later;
    const input = { ...held.input, evidenceRoot: earlier.root };
    expect(await turnJudgmentAtStop(input, held.ports)).toContain("of an earlier turn");
    held.closeMarker();
    // The promise gets its record, and the turn says so after the hold.
    openWork = [MEMORY_WORK, CONCURRENT_WRITE_WORK];
    const corrected = "앞선 턴의 약속을 기록으로 걸었어요(pli_b93b6f56).";
    held.transcript.lines.push(assistant("m5", corrected));
    calls.length = 0;
    await turnJudgmentAtReenteredStop({ ...input, lastAssistantMessage: corrected }, held.ports);
    // The second Stop is given the requirement the named entry broke, with the records as they are.
    const judged = calls[0]!.request as JudgmentRequest;
    expect(judged.untrustedRules.map((rule) => rule.text)).toContain(TURN_PROMISE_REQUIREMENT.text);
    expect(judged.untrustedTurn.openWork).toEqual([MEMORY_WORK, CONCURRENT_WRITE_WORK]);
    const [named, own] = await readTurnJudgments(earlier.root, later);
    expect(named).toMatchObject({
      heldBy: own!.turnKey,
      violations: [{ ruleId: TURN_PROMISE_REQUIREMENT_ID, quote: PROMISE }],
      afterHold: { status: "judged", violations: [] },
    });
  });

  it("judges an earlier turn against the records open when it ended, though one closed since", async () => {
    // Yuna's 16:41Z turn whose judgment did not finish, with the promise's record open. The record
    // closes before her next turn's Stop judges it, because the promised check was done.
    const earlier = await yunaTurn({});
    earlier.ports.openAsk = async () => ({
      judge: { provider: "claude", model: "haiku" },
      ask: async () => ({ status: "failed", reason: "timeout" }),
    });
    await turnJudgmentAtStop(earlier.input, earlier.ports);
    const closedAt = new Date(now.getTime() + 30_000).toISOString();
    const reads: (string | null)[] = [];
    const calls: { stage: string; request: unknown }[] = [];
    const next = await setUp({
      lines: [assistant("m4", "확인했어요.")],
      ask: promiseJudge(calls),
      openWork: async (_root, _agent, since) => {
        reads.push(since);
        return [
          MEMORY_WORK,
          { ...CONCURRENT_WRITE_WORK, state: "open when the turn ended", closedAt },
        ];
      },
      contextEventId: "evt_turn000002",
    });
    const later = new Date(now.getTime() + 60_000);
    next.ports.now = () => later;
    const input = { ...next.input, evidenceRoot: earlier.root };
    expect(await turnJudgmentAtStop(input, next.ports)).toBeNull();
    expect(reads).toEqual([now.toISOString()]);
    const given = new Map(
      calls.map(({ request }) => {
        const { untrustedTurn } = request as JudgmentRequest;
        return [untrustedTurn.messages.at(-1)!.text, untrustedTurn.openWork];
      }),
    );
    // The earlier turn reads the closed record as open when it ended; the new turn does not.
    expect(given.get(LAST_MESSAGE)).toEqual([
      MEMORY_WORK,
      { ...CONCURRENT_WRITE_WORK, state: "open when the turn ended" },
    ]);
    expect(given.get("확인했어요.")).toEqual([MEMORY_WORK]);
    const [named] = await readTurnJudgments(earlier.root, later);
    expect(named).toMatchObject({
      status: "judged",
      violations: [],
      rules: [
        { ruleId: RULE.ruleId, result: "kept" },
        { ruleId: TURN_PROMISE_REQUIREMENT_ID, result: "kept" },
      ],
    });
  });

  it("judges a turn whole again at its second Stop against the records open when it ended", async () => {
    // Yuna's 16:41Z turn with the promise's record open, whose first judgment did not finish. The
    // record closes before the second Stop judges the turn whole, because the promised check was
    // done; the stretch after the hold is judged with the records as they are.
    const closedAt = new Date(now.getTime() + 30_000).toISOString();
    const reads: (string | null)[] = [];
    let closed = false;
    const { root, ports, input, transcript, closeMarker, calls } = await yunaTurn({
      openWork: async (_root, _agent, since) => {
        reads.push(since);
        if (!closed) return [MEMORY_WORK, CONCURRENT_WRITE_WORK];
        const kept = { ...CONCURRENT_WRITE_WORK, state: "open when the turn ended", closedAt };
        return since === null ? [MEMORY_WORK] : [MEMORY_WORK, kept];
      },
    });
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    closeMarker();
    const [own] = await record(root);
    // As when the turn was held and its check had not finished: its second Stop judges it whole.
    await writeTurnJudgments(
      root,
      [{ ...own!, status: "unchecked", reason: "check_unfinished", held: true }],
      { now, waitMs: 1_000 },
    );
    closed = true;
    transcript.lines.push(assistant("m3", "확인했어요."));
    calls.length = 0;
    await turnJudgmentAtReenteredStop({ ...input, lastAssistantMessage: "확인했어요." }, ports);
    expect(reads.at(-1)).toBe(own!.at);
    const given = new Map(
      calls.flatMap(({ stage, request }) => {
        if (stage !== "judge") return [];
        const { untrustedTurn } = request as JudgmentRequest;
        return [[untrustedTurn.messages.at(-1)!.text, untrustedTurn.openWork] as const];
      }),
    );
    expect(given.get(LAST_MESSAGE)).toEqual([
      MEMORY_WORK,
      { ...CONCURRENT_WRITE_WORK, state: "open when the turn ended" },
    ]);
    expect(given.get("확인했어요.")).toEqual([MEMORY_WORK]);
    expect((await record(root))[0]).toMatchObject({
      status: "judged",
      violations: [],
      rules: [
        { ruleId: RULE.ruleId, result: "kept" },
        { ruleId: TURN_PROMISE_REQUIREMENT_ID, result: "kept" },
      ],
    });
  });

  it("lets a turn end whose promise a record covers", async () => {
    const { root, ports, input, calls } = await yunaTurn({
      openWork: async () => [MEMORY_WORK, CONCURRENT_WRITE_WORK],
    });
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    expect(calls.map((call) => call.stage)).toEqual(["judge"]);
    expect((await record(root))[0]).toMatchObject({
      status: "judged",
      rules: [
        { ruleId: RULE.ruleId, result: "kept" },
        { ruleId: TURN_PROMISE_REQUIREMENT_ID, result: "kept" },
      ],
    });
  });

  it("never checks a promise named in a progress line, only in the last message", async () => {
    const { root, ports, input, calls } = await yunaTurn({ at: 0, quote: PROGRESS });
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    expect(calls.map((call) => call.stage)).toEqual(["judge"]);
    expect((await record(root))[0]!.rules).toContainEqual(
      expect.objectContaining({ ruleId: TURN_PROMISE_REQUIREMENT_ID, result: "cleared" }),
    );
  });

  it("gives no requirement where the repository keeps no work records", async () => {
    const { root, ports, input, calls } = await yunaTurn({ openWork: async () => null });
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    expect((calls[0]!.request as JudgmentRequest).untrustedRules).toHaveLength(1);
    expect((await record(root))[0]!.rules.map((rule) => rule.ruleId)).toEqual([RULE.ruleId]);
  });

  it("gives no requirement to a session no Lervo agent runs", async () => {
    const { root, ports, input, calls } = await yunaTurn({});
    ports.agent = async () => null;
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    expect((calls[0]!.request as JudgmentRequest).untrustedRules).toHaveLength(1);
    expect((await record(root))[0]).toMatchObject({ status: "judged", agentId: null });
  });

  it("leaves the turn unchecked, with no call, when its open records cannot be read", async () => {
    const { root, ports, input, calls } = await yunaTurn({
      openWork: async () => {
        throw new Error("store locked");
      },
    });
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    expect(calls).toEqual([]);
    expect((await record(root))[0]).toMatchObject({
      status: "unchecked",
      reason: "work_unreadable",
      rules: [
        { ruleId: RULE.ruleId, result: "unchecked" },
        { ruleId: TURN_PROMISE_REQUIREMENT_ID, result: "unchecked" },
      ],
    });
  });
});
