import { lstat, mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  derivedMap,
  RECORD_SHAPE,
  type WorkRecord,
  type WorkAgent,
  type WorkLedger,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { residentRoomPorts } from "../src/work-link-resident.js";
import { TurnWords, type PersistWords } from "../src/work-room-words.js";
import { StepTimes } from "../src/work-step-times.js";
import { TURN_END_STEPS } from "../src/work-turn-end-cost.js";
import {
  EXCHANGE_CHARACTERS,
  forgetOwnWords,
  KEPT_EXCHANGES,
  keepWorkWords,
  persistWorkWords,
  readWorkWords,
  removeOldWorkWords,
  WORDS_FILE_BYTES,
  wordsFile,
} from "../src/work-words-store.js";

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return { ...real, stat: vi.fn(real.stat) };
});

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function directory(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lervo-work-words-"));
  roots.push(root);
  return root;
}

const item = "pli_0123456789abcdef01234567";
const bora: WorkAgent = { kind: "agent", agentId: "agt_bora", workspaceId: "wsp_room" };
const exchange = (revision: number, text: string) => ({
  revision,
  cause: "problem" as const,
  by: { agentId: "agt_bora", workspaceId: "wsp_room" },
  at: `2026-12-06T00:00:${String(revision).padStart(2, "0")}.000Z`,
  text,
});

describe("the words exchanged on a piece of work (ADR-0726 decision 1)", () => {
  it("keeps the newest exchanges once each, with their words bounded", async () => {
    const at = await directory();
    for (let revision = 1; revision <= KEPT_EXCHANGES + 2; revision += 1)
      await keepWorkWords([item], () => exchange(revision, `finding ${revision}`), at);
    // The same agent's words at the same revision are kept once.
    await keepWorkWords([item], () => exchange(KEPT_EXCHANGES + 2, "finding again"), at);
    const kept = await readWorkWords(item, at);
    expect(kept).toHaveLength(KEPT_EXCHANGES);
    expect(kept[0]!.revision).toBe(3);
    expect(kept.at(-1)).toMatchObject({ revision: KEPT_EXCHANGES + 2, text: "finding again" });
    await keepWorkWords([item], () => exchange(20, "x".repeat(EXCHANGE_CHARACTERS + 50)), at);
    expect((await readWorkWords(item, at)).at(-1)!.text).toHaveLength(EXCHANGE_CHARACTERS);
    // A name that is not a work record's is never a path.
    await keepWorkWords(["../escape"], () => exchange(1, "x"), at);
    expect(await readWorkWords("../escape", at)).toEqual([]);
  });

  it("keeps the words of every agent that writes at once (pli_37505f40)", async () => {
    const at = await directory();
    const agents = Array.from({ length: KEPT_EXCHANGES }, (_, n) => `agt_${n}`);
    const words = (agentId: string) => ({
      ...exchange(1, `from ${agentId}`),
      by: { agentId, workspaceId: "wsp_room" },
      message: true as const,
    });
    const texts = async () => (await readWorkWords(item, at)).map(({ text }) => text).sort();
    const [leaving, ...staying] = agents;
    await keepWorkWords([item], () => words(leaving!), at);
    // One takes its words back while the others keep theirs.
    await Promise.all([
      forgetOwnWords([item], words(leaving!), at),
      ...staying.map((agentId) => keepWorkWords([item], () => words(agentId), at)),
    ]);
    expect(await texts()).toEqual(staying.map((agentId) => `from ${agentId}`).sort());
  });

  it("takes back only the words of the agent whose change was not written", async () => {
    const at = await directory();
    const own = { ...exchange(1, "from Bora"), message: true as const };
    const other = { ...own, by: { ...own.by, agentId: "agt_orin" }, text: "from Orin" };
    await keepWorkWords([item], () => own, at);
    // Another agent's command kept its words in the same millisecond.
    await keepWorkWords([item], () => other, at);
    await forgetOwnWords([item], own, at);
    expect((await readWorkWords(item, at)).map(({ text }) => text)).toEqual(["from Orin"]);
  });

  it("never lets later words push out the newest question, which may still be open", async () => {
    const at = await directory();
    const keep = (revision: number, text: string, question = false) =>
      keepWorkWords(
        [item],
        () => ({ ...exchange(revision, text), ...(question ? { question: true as const } : {}) }),
        at,
      );
    await keep(1, "an earlier question", true);
    await keep(2, "the open question", true);
    // Long Korean words fill the file before the count does.
    for (let revision = 3; revision <= KEPT_EXCHANGES + 4; revision += 1)
      await keep(revision, "가".repeat(EXCHANGE_CHARACTERS));
    const kept = await readWorkWords(item, at);
    expect(kept.length).toBeLessThanOrEqual(KEPT_EXCHANGES);
    expect(kept.filter(({ question }) => question)).toMatchObject([{ text: "the open question" }]);
    expect(kept.at(-1)!.revision).toBe(KEPT_EXCHANGES + 4);
    expect((await stat(join(at, `${item}.json`))).size).toBeLessThanOrEqual(WORDS_FILE_BYTES);
  });

  it("records the revision, last change, and time from the ledger", async () => {
    const at = await directory();
    const ledger = {
      records: derivedMap(
        new Map([[item, { itemId: item, revision: 4 } as WorkRecord]]),
        RECORD_SHAPE,
      ),
      causes: new Map([[item, "answered"]]),
      changedAt: new Map([[item, "2026-12-06T01:00:00.000Z"]]),
    } as unknown as WorkLedger;
    await persistWorkWords(at)({
      ledger,
      agent: bora,
      itemIds: [item],
      text: "네, 그렇게 하겠습니다.",
    });
    expect(await readWorkWords(item, at)).toEqual([
      {
        revision: 4,
        cause: "answered",
        by: { agentId: "agt_bora", workspaceId: "wsp_room" },
        at: "2026-12-06T01:00:00.000Z",
        text: "네, 그렇게 하겠습니다.",
      },
    ]);
  });

  it("hands a turn's words to persistence when the turn ends, and tells a miss without failing the end", async () => {
    const seen: Parameters<PersistWords>[0][] = [];
    const ledger = {
      records: derivedMap(
        new Map([[item, { itemId: item, revision: 2 } as WorkRecord]]),
        RECORD_SHAPE,
      ),
      called: new Map(),
      reached: new Map(),
    } as unknown as WorkLedger;
    let ms = 0;
    const steps = new StepTimes(TURN_END_STEPS, () => new Date(ms).toISOString());
    const words = new TurnWords(async (input) => {
      seen.push(input);
      ms += 40;
      throw new Error("disk full");
    });
    const unkept: unknown[] = [];
    const saved = await words.saved(
      { ledger: async () => ledger, wordsUnkept: (error) => unkept.push(error) },
      { root: "/repo", agent: bora },
      "Found a problem: the cap evicts.",
      "whole",
      steps,
      async () => ({ changed: [item] }),
    );
    expect(saved).toEqual({ changed: [item] });
    expect(unkept).toEqual([new Error("disk full")]);
    expect(seen).toEqual([
      { ledger, agent: bora, itemIds: [item], text: "Found a problem: the cap evicts." },
    ]);
    expect(steps.read().words).toBe(40);
  });

  it("logs words that could not be kept by the error's name and code, never its path (pli_37505f40)", () => {
    const lines: string[] = [];
    const ports = residentRoomPorts(
      () => undefined,
      (line) => lines.push(line),
      () => undefined,
    );
    ports.wordsUnkept!(Object.assign(new Error("open /private/words"), { code: "EACCES" }));
    expect(lines).toEqual(["work_words_unkept error=Error:EACCES"]);
  });

  it("keeps long Korean exchanges readable: the oldest leave until the file fits a read", async () => {
    const at = await directory();
    for (let revision = 1; revision <= KEPT_EXCHANGES + 1; revision += 1)
      await keepWorkWords([item], () => exchange(revision, "가".repeat(EXCHANGE_CHARACTERS)), at);
    const kept = await readWorkWords(item, at);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.at(-1)!.revision).toBe(KEPT_EXCHANGES + 1);
    // The newest are kept in order, with no gap.
    expect(kept.map(({ revision }) => revision)).toEqual(
      Array.from({ length: kept.length }, (_, index) => KEPT_EXCHANGES + 2 - kept.length + index),
    );
    expect((await stat(join(at, `${item}.json`))).size).toBeLessThanOrEqual(WORDS_FILE_BYTES);
  });

  it("measures the bytes it writes: a file whose compact form fits but written form does not is trimmed", async () => {
    const at = await directory();
    // Four-byte characters, five exchanges: find a length whose compact JSON is just under the
    // bound while the written, indented JSON is over it.
    const exchangesOf = (length: number) =>
      Array.from({ length: 5 }, (_, index) => exchange(index + 1, "😀".repeat(length)));
    let length = 1;
    while (
      Buffer.byteLength(
        JSON.stringify({ schemaVersion: 1, itemId: item, exchanges: exchangesOf(length + 1) }),
      ) <=
      WORDS_FILE_BYTES - 100
    )
      length += 1;
    const compact = JSON.stringify({
      schemaVersion: 1,
      itemId: item,
      exchanges: exchangesOf(length),
    });
    expect(Buffer.byteLength(compact)).toBeLessThanOrEqual(WORDS_FILE_BYTES - 100);
    expect(Buffer.byteLength(wordsFile(item, exchangesOf(length)))).toBeGreaterThan(
      WORDS_FILE_BYTES,
    );
    for (let revision = 1; revision <= 5; revision += 1)
      await keepWorkWords([item], () => exchange(revision, "😀".repeat(length)), at);
    expect((await stat(join(at, `${item}.json`))).size).toBeLessThanOrEqual(WORDS_FILE_BYTES);
    const kept = await readWorkWords(item, at);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.at(-1)!.revision).toBe(5);
  });
});

describe("words nothing touched for 30 days (pli_8dca1c5b)", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = Date.parse("2026-12-24T00:00:00.000Z");
  const aged = async (at: string, name: string, days: number) => {
    await writeFile(join(at, name), "{}");
    const time = new Date(NOW - days * DAY);
    await utimes(join(at, name), time, time);
  };

  it("removes them, counts them, and keeps the rest", async () => {
    const at = await directory();
    await aged(at, "old.json", 31);
    await aged(at, "recent.json", 29);
    expect(await removeOldWorkWords(NOW, at)).toBe(1);
    expect(await readdir(at)).toEqual(["recent.json"]);
  });

  it("leaves words a turn's end kept between its two looks at the file (pli_81646af6)", async () => {
    const at = await directory();
    await aged(at, `${item}.json`, 31);
    vi.mocked(stat).mockImplementationOnce(async (path) => {
      const old = await lstat(path);
      await keepWorkWords([item], () => exchange(3, "kept meanwhile"), at);
      return old;
    });
    expect(await removeOldWorkWords(NOW, at)).toBe(0);
    expect(await readWorkWords(item, at)).toMatchObject([{ text: "kept meanwhile" }]);
  });

  it("removes nothing where no words were ever kept, and fails on a folder it cannot read", async () => {
    const at = await directory();
    expect(await removeOldWorkWords(NOW, join(at, "none"))).toBe(0);
    await writeFile(join(at, "file"), "");
    await expect(removeOldWorkWords(NOW, join(at, "file"))).rejects.toThrow("ENOTDIR");
  });

  it("is no part of keeping a turn's words, which reads only the records it keeps", async () => {
    const at = await directory();
    const other = "pli_00000000000000000000000f.json";
    await writeFile(join(at, other), "{}");
    await utimes(join(at, other), new Date(0), new Date(0));
    await keepWorkWords([item], () => exchange(1, "finding"), at);
    expect((await readdir(at)).toSorted()).toEqual([other, `${item}.json`]);
  });
});

describe("the agents whose turn changed a record (pli_da69b098)", () => {
  it("dates each writer by its latest change of the record, so a turn that ran then is waited for", () => {
    // One writer reached three agents with the same record; its latest change, neither its first nor
    // its last listed, is the one a turn still running may have made.
    const ledger = {
      reached: new Map([
        [
          "agt_yuna\0wsp_room",
          [
            { agentId: "agt_bora", itemId: item, at: "2026-12-02T10:01:00.000Z" },
            { agentId: "agt_eren", itemId: item, at: "2026-12-02T10:04:00.000Z" },
            { agentId: "agt_haru", itemId: item, at: "2026-12-02T10:02:00.000Z" },
            { agentId: "agt_bora", itemId: "pli_other", at: "2026-12-02T10:09:00.000Z" },
          ],
        ],
        [
          "agt_noel\0wsp_room",
          [{ agentId: "agt_bora", itemId: item, at: "2026-12-02T10:02:00.000Z" }],
        ],
      ]),
    } as unknown as WorkLedger;
    const noel: WorkAgent = { kind: "agent", agentId: "agt_noel", workspaceId: "wsp_room" };
    expect(new TurnWords().writers(ledger, item, noel)).toEqual([
      {
        writer: { kind: "agent", agentId: "agt_yuna", workspaceId: "wsp_room" },
        at: "2026-12-02T10:04:00.000Z",
      },
    ]);
  });
});
