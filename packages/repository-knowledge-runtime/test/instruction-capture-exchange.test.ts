// ADR-0702: the owner's messages in one work record are assessed together, so a correction said
// within minutes wins before anything is stored. The replay is the exchange of 2026-12-03 about
// the color of an unsent mention, which made two wrong rules when each message was read alone.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import {
  EMPTY_WORK_LEDGER,
  listDurableInstructionCandidates,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  exchangeMembers,
  exchangeRequest,
  groupOwnerRecordExchanges,
} from "../src/instruction-capture-exchange.js";
import {
  enqueueInstructionCapture,
  listQueuedInstructionCaptures,
  type QueuedInstructionCapture,
} from "../src/instruction-capture-queue.js";
import { runInstructionCaptureCycle } from "../src/instruction-capture-stage.js";
import { fixture } from "./fixture.js";

let ledger: WorkLedger = EMPTY_WORK_LEDGER;
vi.mock("../src/work-record-store.js", async (load) => ({
  ...(await load<typeof import("../src/work-record-store.js")>()),
  readWorkLedger: () => ledger,
}));

const execute = promisify(execFile);
const digest = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const RECORD = `pli_${"c".repeat(24)}`;
const at = (time: string) => new Date(`2026-12-03T${time}Z`);

/** The four messages, each with the reply it answered, in the order the owner sent them. */
const EXCHANGE = [
  [
    "04:29:52",
    "@Yuna 저렇게 말고 그냥 경고색으로 해 멘션이 파란색이니깐",
    "Unsent mentions get a dotted underline.",
  ],
  [
    "04:30:32",
    "@Yuna 아 그럼 다른색 제안해봐. 디자인 시스템 활용하고",
    "The warning color is reserved for the owner.",
  ],
  [
    "04:32:37",
    "@Yuna amber로해",
    "Proposal: the failed-status color, with an amber variant to compare.",
  ],
  ["04:32:57", "@Yuna 아니다 amber말고 원래 하려던 색으로해", "Amber it is."],
] as const;
const messageId = (index: number) => `msg_${String(index).padStart(24, "a")}`;

/** A ledger in which each of the messages joined `RECORD`, open or closed. */
function recordLedger(state: "open" | "done"): WorkLedger {
  const records = new Map([[RECORD, { itemId: RECORD, state } as unknown as WorkRecord]]);
  const messages = new Map(
    EXCHANGE.map((_, index) => [
      `pli_${String(index).padStart(24, "a")}`,
      { itemId: RECORD, revision: 1 },
    ]),
  );
  return { ...EMPTY_WORK_LEDGER, records, messages };
}

function rule(title: string) {
  return {
    schemaVersion: 1,
    captureClass: "durable_instruction",
    durableInstruction: {
      disposition: "canonical",
      speechAct: "directive",
      authority: "explicit_user",
      durability: "repository",
      operation: "add",
      scope: { kind: "repository", paths: [] },
      title,
      statement: `${title}.`,
      exceptions: [],
      risk: "low",
      conflict: "none",
      confidence: "high",
      reasonIds: ["owner_stated_repository_rule"],
    },
    decision: null,
    reasonIds: [],
  };
}

const opened: Array<{ storage: { close(): Promise<void> }; directory: string }> = [];
afterEach(async () => {
  ledger = EMPTY_WORK_LEDGER;
  for (const f of opened.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function replay() {
  const base = await fixture(true, false, false, 0, 4);
  opened.push(base);
  const providerDirectory = resolve(base.directory, "capture-provider");
  await mkdir(providerDirectory, { recursive: true });
  const executable = resolve(providerDirectory, "claude");
  await copyFile(
    resolve(
      import.meta.dirname,
      "../../../scripts/distribution/fixtures/instruction-capture-claude.mjs",
    ),
    executable,
  );
  await execute("chmod", ["0700", executable]);
  // Read alone, the warning and the amber message each state a rule; the correction states none.
  await writeFile(
    resolve(providerDirectory, "instruction-capture-plan.json"),
    JSON.stringify({
      [digest(EXCHANGE[0][1])]: { response: rule("Unsent mentions use the warning color") },
      [digest(EXCHANGE[2][1])]: { response: rule("Unsent mentions use amber") },
    }),
  );
  for (const [index, [time, ownerTurn, precedingAgentTurn]] of EXCHANGE.entries())
    await enqueueInstructionCapture({
      repositoryRoot: base.root,
      source: "terminal_prompt",
      provider: "claude",
      ownerTurn,
      precedingAgentTurn,
      conversation: null,
      messageId: messageId(index),
      saidAt: at(time),
      now: at(time),
    });
  const calls = async () =>
    (
      await readFile(resolve(providerDirectory, "instruction-capture-calls.jsonl"), "utf8").catch(
        () => "",
      )
    )
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line) as {
            task: string;
            ownerTurnDigest: string;
            earlierOwnerTurnDigests?: string[];
          },
      );
  const cycle = (now: Date) =>
    runInstructionCaptureCycle({
      storage: base.storage,
      provider: "claude",
      executable,
      admissionDirectory: base.admissionDirectory,
      signal: new AbortController().signal,
      liveWorkPending: async () => false,
      now: () => now,
    });
  return { root: base.root, calls, cycle };
}

describe("capturing an owner record as one exchange (ADR-0702)", () => {
  it(
    "replays the color exchange as one assessment and stores no warning or amber rule",
    { timeout: 120_000 },
    async () => {
      const f = await replay();
      ledger = recordLedger("open");
      // The owner wrote in the open record a minute ago: nothing is assessed yet.
      await f.cycle(at("04:33:57"));
      expect(await f.calls()).toEqual([]);
      expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(4);
      // Ten quiet minutes later the four messages are one exchange, read once, last one last.
      await f.cycle(at("04:43:00"));
      const assessments = (await f.calls()).filter(
        (call) => call.task === "instruction_capture_assessment",
      );
      expect(assessments).toEqual([
        expect.objectContaining({
          ownerTurnDigest: digest(EXCHANGE[3][1]),
          earlierOwnerTurnDigests: EXCHANGE.slice(0, 3).map(([, ownerTurn]) => digest(ownerTurn)),
        }),
      ]);
      expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
      expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    },
  );

  it(
    "without a record, reads each message alone, which is how the two rules were made",
    { timeout: 120_000 },
    async () => {
      const f = await replay();
      await f.cycle(at("04:43:00"));
      expect(
        (await listDurableInstructionCandidates(f.root)).map((c) => c.instruction.title).sort(),
      ).toEqual(["Unsent mentions use amber", "Unsent mentions use the warning color"]);
    },
  );
});

describe("grouping the queue by record", () => {
  const capture = (index: number, ownerTurn = `message ${index}`): QueuedInstructionCapture =>
    ({
      schemaVersion: 1,
      captureId: `kcap_${String(index).padStart(24, "0")}`,
      source: "terminal_prompt",
      provider: "claude",
      ownerTurn,
      precedingAgentTurn: `reply ${index}`,
      promptDigest: digest(ownerTurn),
      conversation: null,
      messageId: messageId(index),
      saidAt: new Date(at("04:00:00").getTime() + index * 1000).toISOString(),
      enqueuedAt: at("04:00:00").toISOString(),
      expiresAt: at("23:00:00").toISOString(),
      attempts: 0,
    }) as QueuedInstructionCapture;

  it("assesses a closed record's messages at once, and a message of no record alone", () => {
    const closed = recordLedger("done");
    const lone = { ...capture(9), messageId: `msg_${"f".repeat(24)}` };
    const queued = [capture(1), capture(0), capture(2), lone];
    const { queue, waiting } = groupOwnerRecordExchanges(closed, queued, at("04:00:05"));
    expect(waiting).toEqual([]);
    expect(queue.map((item) => item.captureId)).toEqual([capture(2).captureId, lone.captureId]);
    const last = queue[0]!;
    expect(exchangeRequest(last)).toEqual({
      earlierExchange: [
        { ownerTurn: "message 0", precedingAgentTurn: "reply 0" },
        { ownerTurn: "message 1", precedingAgentTurn: "reply 1" },
      ],
      earlierExchangeOmitted: false,
    });
    expect(exchangeMembers(last).map((item) => item.captureId)).toEqual([
      capture(0).captureId,
      capture(1).captureId,
    ]);
    expect(exchangeRequest(queue[1]!)).toEqual({});
  });

  it("keeps an exchange to 16 messages and says older ones were left out", () => {
    const many = Array.from({ length: 20 }, (_, index) => capture(index));
    const records = new Map([[RECORD, { itemId: RECORD, state: "done" } as unknown as WorkRecord]]);
    const messages = new Map(
      many.map((_, index) => [
        `pli_${String(index).padStart(24, "a")}`,
        { itemId: RECORD, revision: 1 },
      ]),
    );
    const { queue } = groupOwnerRecordExchanges(
      { ...EMPTY_WORK_LEDGER, records, messages },
      many,
      at("05:00:00"),
    );
    expect(queue).toHaveLength(1);
    const request = exchangeRequest(queue[0]!);
    expect(request.earlierExchange).toHaveLength(15);
    expect(request.earlierExchange?.[0]?.ownerTurn).toBe("message 4");
    expect(request.earlierExchangeOmitted).toBe(true);
    expect(exchangeMembers(queue[0]!)).toHaveLength(19);
  });
});
