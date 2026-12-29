import type { WorkRecord } from "@lervo/repository-knowledge";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import { KEPT_MESSAGES } from "./work-origin-fixture.js";
import { readOriginWords, type OriginWords } from "../src/work-origin-words.js";
import {
  MAXIMUM_ORIGINS_SHOWN,
  originsOf,
  originWordsBlocks,
} from "../src/work-origin-words-text.js";

// ADR-0882: a call shows the owner's words its work comes from, read by the message's number from
// the private store of the owner's turns, and says why when it cannot.
const at = "2026-12-22T09:00:00.000Z";
const item = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;
const message = (n: number) => `msg_${n.toString(16).padStart(24, "0")}`;
/** A record another agent gave, from the message, or from none when the origin is left out. */
const recordFrom = (itemId: string, origin?: string) =>
  ({
    ...{ itemId, requester: { kind: "agent", agentId: "agt_juno", workspaceId: "wsp_1" } },
    ...(origin === undefined ? {} : { origin }),
  }) as WorkRecord;
/** What a call shows when one record comes from the first message. */
const alone = { shown: [{ origin: item(1), records: [item(50)] }], left: [], unknown: [] };

async function emptyRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lervo-origin-words-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

describe("the messages a call shows the owner's words of", () => {
  it("names each message once with its records, the called record's first, up to the bound", () => {
    const records = [7, 3, 7, undefined, 5, 9, 3].map((n, index) =>
      recordFrom(item(50 + index), n === undefined ? undefined : item(n)),
    );
    expect(MAXIMUM_ORIGINS_SHOWN).toBe(3);
    expect(originsOf(records)).toEqual({
      shown: [
        { origin: item(7), records: [item(50), item(52)] },
        { origin: item(3), records: [item(51), item(56)] },
        { origin: item(5), records: [item(54)] },
      ],
      left: [{ origin: item(9), records: [item(55)] }],
      unknown: [item(53)],
    });
  });
});

describe("which records count as of unknown origin", () => {
  it("leaves out a record the owner gave, which needs no message named", () => {
    const ofOwner = { ...recordFrom(item(50)), requester: { kind: "owner" } } as WorkRecord;
    expect(originsOf([ofOwner, recordFrom(item(51))]).unknown).toEqual([item(51)]);
  });
});

describe("the text of the owner's words", () => {
  const originWordsText = (...input: Parameters<typeof originWordsBlocks>): string =>
    originWordsBlocks(...input)
      .map(({ text }) => text)
      .join("\n\n");
  const read = (turns: { n: number | null; words: string; cut: number }[], left = {}) =>
    ({
      origin: item(1),
      reading: {
        turns: turns.map(({ n, words, cut }) => ({
          messageId: n === null ? null : message(n),
          saidAt: at,
          words,
          cut,
        })),
        ...{ beyondBound: 0, unreadable: 0, unaddressed: 0 },
        ...left,
      },
    }) as OriginWords;

  it("shows the message first with its number, then the earlier words, newest first", () => {
    const text = originWordsText(alone, [
      read([
        { n: 1, words: "Go on.", cut: 0 },
        { n: 0, words: "Keep the purpose with the work.", cut: 120 },
      ]),
    ]);
    expect(text).toBe(
      [
        `[Lervo room] The owner's words behind ${item(50)}, newest first; the first is the message that started it:`,
        `- ${message(1)}, said ${at}:\nGo on.`,
        `- said ${at}:\nKeep the purpose with the work.\n(120 more characters not shown)`,
      ].join("\n"),
    );
  });

  it("names what it left out: beyond the bound, unreadable, and without an agent", () => {
    const left = [item(8), item(9)].map((origin, n) => ({ origin, records: [item(60 + n)] }));
    const text = originWordsText({ ...alone, left }, [
      read([{ n: 1, words: "Go on.", cut: 0 }], {
        beyondBound: 2,
        unreadable: 1,
        unaddressed: 4,
      }),
    ]);
    expect(text).toContain(
      "Not shown: 2 earlier beyond the bound; 1 kept that did not read; 4 kept without the agent they went to.",
    );
    expect(text).toContain(
      `[Lervo room] 2 more of the owner's messages are not shown, behind ${item(60)}, ${item(61)}.`,
    );
  });

  it("says each unknown with its code and never as no words", () => {
    for (const unknown of [
      "owner_words_not_kept",
      "owner_words_unreadable",
      "owner_words_unread",
    ] as const) {
      const text = originWordsText(alone, [{ origin: item(1), unknown, unreadable: 0 }]);
      expect(text).toMatch(
        new RegExp(
          `^\\[Lervo room\\] ${unknown}: Lervo could not show the owner's words behind ${item(50)} \\(${message(1)}\\): .+\\.$`,
          "u",
        ),
      );
    }
    expect(originWordsText({ shown: [], left: [], unknown: [] }, [])).toBe("");
  });

  it("marks only a block that holds the owner's words as theirs", () => {
    const origins = originsOf([
      recordFrom(item(50), item(1)),
      recordFrom(item(51), item(2)),
      recordFrom(item(52)),
    ]);
    const blocks = originWordsBlocks(origins, [
      { origin: item(1), unknown: "owner_words_not_kept", unreadable: 0 },
      { ...read([{ n: 2, words: "Second.", cut: 0 }]), origin: item(2) },
    ]);
    expect(blocks.map(({ words }) => words)).toEqual([
      undefined,
      undefined,
      { origin: item(2), records: [item(51)] },
    ]);
  });

  it("gives each message its own records when several are shown", () => {
    const text = originWordsText(
      originsOf([recordFrom(item(50), item(1)), recordFrom(item(51), item(2))]),
      [read([{ n: 1, words: "First.", cut: 0 }]), read([{ n: 2, words: "Second.", cut: 0 }])],
    );
    const [first, second] = text.split("\n\n");
    expect(first).toContain(`behind ${item(50)}, newest`);
    expect(first).toContain("First.");
    expect(second).toContain(`behind ${item(51)}, newest`);
    expect(second).toContain("Second.");
  });

  // ADR-0993: nothing shown would read as if the owner had said nothing. The words of one record
  // must not read as those of another, whichever of them has none (Nari on #2516).
  it.each([
    { none: "the called record", called: undefined, result: item(1) },
    { none: "a result", called: item(1), result: undefined },
  ])(
    "names the records of unknown origin apart from the words, for $none",
    ({ called, result }) => {
      const origins = originsOf([recordFrom(item(50), called), recordFrom(item(51), result)]);
      const [known, unknown] = called === undefined ? [item(51), item(50)] : [item(50), item(51)];
      expect(originWordsText(origins, [read([{ n: 1, words: "Go on.", cut: 0 }])])).toBe(
        [
          `[Lervo room] owner_words_origin_unknown: Lervo does not know which of the owner's messages is behind ${unknown}, because no message is named there. Take no other message of the owner's for it.`,
          "",
          `[Lervo room] The owner's words behind ${known}, newest first; the first is the message that started it:`,
          `- ${message(1)}, said ${at}:\nGo on.`,
        ].join("\n"),
      );
    },
  );
});

describe("reading the owner's words by the message's number", () => {
  it("says not kept where the store holds no such message", async () => {
    const root = await emptyRoot();
    expect(await readOriginWords(root, item(1), new Date(at))).toEqual({
      origin: item(1),
      unknown: "owner_words_not_kept",
      unreadable: 0,
    });
  });

  it("says unreadable, not not kept, where a kept file that did not read may be the message", async () => {
    const root = await emptyRoot();
    const turns = join(root, KEPT_MESSAGES);
    await mkdir(turns, { recursive: true });
    await writeFile(
      join(turns, `${String(Date.parse(at)).padStart(15, "0")}-${"a".repeat(24)}.json`),
      "{",
    );
    expect(await readOriginWords(root, item(1), new Date(at))).toEqual({
      origin: item(1),
      unknown: "owner_words_unreadable",
      unreadable: 1,
    });
  });

  it("says unreadable, not none, where the store does not read", async () => {
    const root = await emptyRoot();
    const turns = join(root, KEPT_MESSAGES);
    await mkdir(dirname(turns), { recursive: true });
    // The list of kept turns is a file where a directory belongs, so listing it fails.
    await writeFile(turns, "not a directory");
    expect(await readOriginWords(root, item(1), new Date(at))).toEqual({
      origin: item(1),
      unknown: "owner_words_unreadable",
      unreadable: 0,
    });
  });
});
