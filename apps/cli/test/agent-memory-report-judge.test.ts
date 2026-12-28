import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import { assignWork, finishWork, returnWork, type WorkAgent } from "@lervo/repository-knowledge";
import { moveWork, type OwnerRuleTurnCallAnswer } from "@lervo/repository-knowledge-runtime";
import { expect, it } from "vitest";

import { runAgentMemoryReportCommand } from "../src/agent-memory-report-command.js";
import { REPEATED_MISTAKE_BASELINE_ASKING } from "../src/repeated-mistake-baseline.js";
import type { OpenTurnJudgmentAsk } from "../src/turn-judgment-ask.js";
import { keepWorkWords } from "../src/work-words-store.js";
import { io, repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

const agent = (hex: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${hex.repeat(24)}`,
  workspaceId: "wsp_room",
});
const [yuna, juno] = [agent("1"), agent("2")];
const id = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;
const minute = (n: number) => `2026-12-20T00:${String(n).padStart(2, "0")}:00.000Z`;

/** Yuna gives Juno the work and sends its result back at `at`, saying `reason`. */
async function sentBack(storage: ProjectStorage, itemId: string, at: string, reason: string) {
  const moves: Parameters<typeof moveWork>[1][] = [
    (ledger) =>
      assignWork(ledger, {
        itemId,
        by: yuna,
        to: juno,
        parentId: null,
        title: `work ${itemId}`,
        doneWhen: "it is done",
        after: [],
        reviews: null,
        now: at,
      }),
    (ledger) =>
      finishWork(ledger, {
        itemId,
        by: juno,
        turnItemId: itemId,
        result: { commit: null, branch: null, verdict: null, messageDigest: null },
        now: at,
      }),
    (ledger) => returnWork(ledger, { itemId, by: yuna }),
  ];
  for (const decide of moves)
    expect(moveWork(storage, decide, { now: at })).toMatchObject({ ok: true });
  await keepWorkWords([itemId], () => ({
    revision: 3,
    cause: "returned",
    by: { agentId: `agt_${"1".repeat(24)}`, workspaceId: "wsp_room" },
    at,
    text: reason,
    reason: true,
  }));
}

/** A project where Juno was corrected on two works, and the report command over that hour. */
async function corrected() {
  const { root } = await repository(22);
  const storage = await openProjectStorage(root);
  await sentBack(storage, id(1), minute(1), "a failed read shows as empty");
  await sentBack(storage, id(2), minute(2), "unreadable reads as free");
  await storage.close();
  return async (args: string[], openAsk?: OpenTurnJudgmentAsk) => {
    const session = io(root);
    const exit = await runAgentMemoryReportCommand(
      ["report", "--since", minute(0), "--until", minute(59), "--json", ...args],
      session.value,
      openAsk,
    );
    const stderr = session.stderr.join("");
    expect(exit, stderr).toBe(0);
    return { stderr, repeated: JSON.parse(session.stdout.join("")).repeated };
  };
}

/** A judge that gives one answer to each call, and what it was opened with. */
function judgeAnswering(answer: OwnerRuleTurnCallAnswer) {
  const opened: unknown[] = [];
  const openAsk: OpenTurnJudgmentAsk = async (provider, _deadline, tier) => {
    opened.push([provider, tier]);
    return { judge: REPEATED_MISTAKE_BASELINE_ASKING.judge, ask: async () => answer };
  };
  return { opened, openAsk };
}

it("asks the strong judge once with --judge, and later reports count its kept verdict", async () => {
  const report = await corrected();
  const { opened, openAsk } = judgeAnswering({
    status: "answered",
    usage: null,
    value: {
      schemaVersion: 1,
      problems: ["An unreadable state reads as free."],
      each: [
        {
          earlier: 1,
          verdict: "same",
          earlierQuote: "failed read shows as empty",
          nowQuote: "unreadable reads as free",
          mistake: "A failed read passes as a normal state.",
        },
      ],
    },
  });
  // Without the flag no judge is opened.
  expect((await report([], openAsk)).repeated).toMatchObject({ judged: 0, undecided: 1 });
  expect(opened).toEqual([]);
  const repeated = { corrections: 2, judged: 1, repeated: 1, undecided: 0 };
  expect(await report(["--judge"], openAsk)).toMatchObject({ stderr: "", repeated });
  expect((await report([])).repeated).toMatchObject(repeated);
  // Nothing is open any more, so no judge is opened again.
  await report(["--judge"], openAsk);
  expect(opened).toEqual([[REPEATED_MISTAKE_BASELINE_ASKING.judge.provider, "strong"]]);
});

it("names a run that left corrections unjudged by its code, and still reports", async () => {
  const report = await corrected();
  const { openAsk } = judgeAnswering({ status: "failed", reason: "call_failed" });
  const { stderr, repeated } = await report(["--judge"], openAsk);
  expect(stderr).toBe(
    "repeated_mistake_judging_incomplete: Judged 0 of 1 open corrections; 1 calls gave no answer that reads and 0 were not made. The verdicts so far are kept, so the same command goes on with the rest once the provider answers.\n",
  );
  expect(repeated).toMatchObject({ judged: 0, undecided: 1 });
});
