// ADR-0702: the owner's messages in one work record are assessed together, so a correction said
// within minutes wins before anything is stored. The replay is the exchange of 2026-12-03 about
// the color of an unsent mention, which made two wrong rules when each message was read alone.
import { createHash } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  derivedMap,
  EMPTY_WORK_LEDGER,
  MESSAGE_SHAPE,
  RECORD_SHAPE,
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
import { readHeldCaptures } from "../src/instruction-capture-held-rule.js";
import { recordOwnerTurn } from "../src/instruction-capture-owner-turn.js";
import { runInstructionCaptureCycle } from "../src/instruction-capture-stage.js";
import {
  MAXIMUM_CAPTURE_TOKENS_PER_DAY,
  readInstructionCaptureState,
  writeInstructionCaptureState,
} from "../src/instruction-capture-state.js";
import { fixture } from "./fixture.js";
import { installInstructionCaptureProvider } from "./instruction-capture-provider.js";

let ledger: WorkLedger = EMPTY_WORK_LEDGER;
vi.mock("../src/work-record-store.js", async (load) => ({
  ...(await load<typeof import("../src/work-record-store.js")>()),
  readWorkLedger: () => ledger,
}));

const digest = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const RECORD = `pli_${"c".repeat(24)}`;
const at = (time: string) => new Date(`2026-12-03T${time}Z`);

/** Four synthetic messages, each with the reply it answered, in the order they were sent. */
const EXCHANGE = [
  [
    "04:29:52",
    "@Yuna Not like that. Use the warning color, since mentions are blue.",
    "Unsent mentions get a dotted underline.",
  ],
  [
    "04:30:32",
    "@Yuna Then suggest another color from the design system.",
    "The warning color is reserved for the owner.",
  ],
  [
    "04:32:37",
    "@Yuna Make it amber.",
    "Proposal: the failed-status color, with an amber variant to compare.",
  ],
  ["04:32:57", "@Yuna No, not amber. Use the color you meant at first.", "Amber it is."],
] as const;
const messageId = (index: number) => `msg_${String(index).padStart(24, "a")}`;

/** A ledger in which each of the messages joined `RECORD`, open or closed. */
function recordLedger(state: "open" | "done", count: number = EXCHANGE.length): WorkLedger {
  const records = derivedMap(
    new Map([[RECORD, { itemId: RECORD, state } as unknown as WorkRecord]]),
    RECORD_SHAPE,
  );
  const messages = derivedMap(
    new Map(
      Array.from({ length: count }, (_, index) => [
        `pli_${String(index).padStart(24, "a")}`,
        { itemId: RECORD, revision: 1 },
      ]),
    ),
    MESSAGE_SHAPE,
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

async function replay(
  exchange: ReadonlyArray<readonly [string, string, string]> = EXCHANGE,
  planned: Record<string, { response: ReturnType<typeof rule> }> = {},
) {
  const base = await fixture(true, false, false, 0, 4);
  opened.push(base);
  const providerDirectory = resolve(base.directory, "capture-provider");
  const executable = await installInstructionCaptureProvider(providerDirectory);
  // Read alone, the warning and the amber message each state a rule; the correction states none.
  await writeFile(
    resolve(providerDirectory, "instruction-capture-plan.json"),
    JSON.stringify({
      [digest(EXCHANGE[0][1])]: { response: rule("Unsent mentions use the warning color") },
      [digest(EXCHANGE[2][1])]: { response: rule("Unsent mentions use amber") },
      ...planned,
    }),
  );
  for (const [index, [time, ownerTurn, precedingAgentTurn]] of exchange.entries())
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
            earlierTurnDigests?: string[];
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
    "settles the earlier messages with a rule that is held because its text does not fit one",
    { timeout: 120_000 },
    async () => {
      // 54 Korean characters pass the assessment's 160 characters and not the rule's 160 bytes.
      const title = "가".repeat(54);
      const f = await replay(EXCHANGE, { [digest(EXCHANGE[3][1])]: { response: rule(title) } });
      ledger = recordLedger("open");
      for (const time of ["04:43:00", "05:43:00", "06:43:00"]) await f.cycle(at(time));
      expect(await readHeldCaptures(f.root)).toEqual([
        expect.objectContaining({ title, reasonIds: ["rule_text_invalid"] }),
      ]);
      expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    },
  );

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

describe("an open record whose owner keeps writing", () => {
  it(
    "assesses every one of 20 messages, in two batches, and removes none unread",
    { timeout: 120_000 },
    async () => {
      const twenty = Array.from({ length: 20 }, (_, index) => {
        const time = new Date(at("05:00:00").getTime() + index * 30_000)
          .toISOString()
          .slice(11, 19);
        return [time, `@Yuna message ${index}`, `reply ${index}`] as const;
      });
      const f = await replay(twenty);
      ledger = recordLedger("open", 20);
      // The owner wrote 30 seconds ago, but the first 16 fill a batch.
      await f.cycle(at("05:10:00"));
      expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(4);
      await f.cycle(at("05:21:00"));
      const read = (await f.calls())
        .filter((call) => call.task === "instruction_capture_assessment")
        .flatMap((call) => [...(call.earlierOwnerTurnDigests ?? []), call.ownerTurnDigest]);
      expect(read).toEqual(twenty.map(([, ownerTurn]) => digest(ownerTurn)));
      expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
    },
  );
});

describe("what the owner said before the messages of a record (ADR-0954)", () => {
  const YUNA = `agt_${"1".repeat(24)}`;
  const NARI = `agt_${"2".repeat(24)}`;
  const BEFORE = [
    ["04:20:00", "The invoice total jumps when it loads.", YUNA],
    ["04:21:00", "The seat map is slow.", NARI],
    ["04:22:00", "Show me the invoice again.", YUNA],
  ] as const;

  /** Keeps `BEFORE` and then the exchange itself, as the app does when the owner sends each. */
  async function keepTurns(root: string, addressed: boolean) {
    const sent = [
      ...BEFORE.map(([time, turn, agent], index) => ({ time, turn, agent, id: index + 50 })),
      ...EXCHANGE.map(([time, turn], index) => ({ time, turn, agent: YUNA, id: index })),
    ];
    for (const { time, turn, agent, id } of sent)
      await recordOwnerTurn(root, {
        turn,
        precedingAgentTurn: null,
        messageId: messageId(id),
        ...(addressed ? { addressedAgentId: agent } : {}),
        now: at(time),
      });
  }

  it(
    "gives the writer and the check the same agent's earlier messages, and none of the exchange",
    { timeout: 120_000 },
    async () => {
      // The third message states the rule, so the exchange that ends with it reaches the check.
      const f = await replay(EXCHANGE.slice(0, 3));
      await keepTurns(f.root, true);
      ledger = recordLedger("done", 3);
      await f.cycle(at("04:43:00"));
      const calls = await f.calls();
      expect(calls.map((call) => call.task)).toEqual([
        "instruction_capture_assessment",
        "durable_instruction_cross_check",
      ]);
      const invoice = [digest(BEFORE[0][1]), digest(BEFORE[2][1])];
      expect(calls.map((call) => call.earlierTurnDigests)).toEqual([invoice, invoice]);
    },
  );

  it(
    "gives none when the kept messages do not say which agent they went to",
    { timeout: 120_000 },
    async () => {
      const f = await replay(EXCHANGE.slice(0, 3));
      await keepTurns(f.root, false);
      ledger = recordLedger("done", 3);
      await f.cycle(at("04:43:00"));
      const calls = await f.calls();
      expect(calls).toHaveLength(2);
      expect(calls.map((call) => call.earlierTurnDigests)).toEqual([[], []]);
    },
  );
});

describe("a ready batch the budget holds back", () => {
  it(
    "renews every message of the batch, so none expires before it is read",
    { timeout: 120_000 },
    async () => {
      const f = await replay();
      ledger = recordLedger("done");
      const now = at("05:00:00");
      const state = await readInstructionCaptureState(f.root);
      await writeInstructionCaptureState(
        f.root,
        {
          ...state,
          budget: {
            day: now.toISOString().slice(0, 10),
            hour: now.toISOString().slice(0, 13),
            assessmentsToday: 0,
            assessmentsThisHour: 0,
            tokensToday: MAXIMUM_CAPTURE_TOKENS_PER_DAY,
          },
        },
        now,
      );
      await f.cycle(now);
      expect(await f.calls()).toEqual([]);
      const reset = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
      const queued = await listQueuedInstructionCaptures(f.root);
      expect(queued).toHaveLength(4);
      expect(queued.map((capture) => Date.parse(capture.expiresAt))).toEqual(
        queued.map(() => reset + 24 * 3_600_000),
      );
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
    });
    expect(exchangeMembers(last).map((item) => item.captureId)).toEqual([
      capture(0).captureId,
      capture(1).captureId,
    ]);
    expect(exchangeRequest(queue[1]!)).toEqual({});
  });

  it("reads a full batch of an open record at once, and keeps the rest waiting", () => {
    const many = Array.from({ length: 20 }, (_, index) => capture(index));
    const busy = recordLedger("open", 20);
    // The owner wrote a second ago, but 16 messages fill a batch, so it is read now.
    const first = groupOwnerRecordExchanges(busy, many, at("04:00:20"));
    expect(first.queue.map((item) => item.captureId)).toEqual([capture(15).captureId]);
    expect(exchangeRequest(first.queue[0]!).earlierExchange?.[0]?.ownerTurn).toBe("message 0");
    expect(exchangeMembers(first.queue[0]!)).toHaveLength(15);
    expect(first.waiting.map((item) => item.captureId)).toEqual(
      many.slice(16).map((item) => item.captureId),
    );
    // Once the batch settles, the other four wait for the owner to go quiet.
    const rest = many.slice(16);
    expect(groupOwnerRecordExchanges(busy, rest, at("04:00:30")).queue).toEqual([]);
    const later = groupOwnerRecordExchanges(busy, rest, at("04:11:00"));
    expect(later.queue.map((item) => item.captureId)).toEqual([capture(19).captureId]);
    expect(exchangeMembers(later.queue[0]!)).toHaveLength(3);
  });

  it("names when an open record's quiet time releases its messages, so the fence can wake then", () => {
    const rest = Array.from({ length: 3 }, (_, index) => capture(index));
    const open = groupOwnerRecordExchanges(recordLedger("open", 3), rest, at("04:00:30"));
    expect(open.queue).toEqual([]);
    // The last message was said at 04:00:02; the record goes quiet ten minutes later (ADR-0727).
    expect(open.releaseAt).toBe(at("04:10:02").getTime());
    // ADR-0736: the record they wait for is named, so only its change wakes the resident.
    expect(open.waitingRecords).toHaveLength(1);
    expect(groupOwnerRecordExchanges(recordLedger("done", 3), rest, at("04:00:30")).releaseAt).toBe(
      null,
    );
  });
});
