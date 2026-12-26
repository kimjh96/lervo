import type { WorkRecord } from "@lervo/repository-knowledge";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import { readOriginWords, type OriginWords } from "../src/work-origin-words.js";
import {
  MAXIMUM_ORIGINS_SHOWN,
  originsOf,
  originUnknown,
  originWordsText,
} from "../src/work-origin-words-text.js";

// ADR-0882: a call shows the owner's words its work comes from, read by the message's number from
// the private store of the owner's turns, and says why when it cannot.
const at = "2026-12-22T09:00:00.000Z";
const item = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;
const message = (n: number) => `msg_${n.toString(16).padStart(24, "0")}`;
const recordFrom = (origin?: string) =>
  ({ ...(origin === undefined ? {} : { origin }) }) as WorkRecord;

async function emptyRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lervo-origin-words-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

describe("the messages a call shows the owner's words of", () => {
  it("names each message once, the called record's first, up to the bound", () => {
    const records = [7, 3, 7, undefined, 5, 9, 3].map((n) =>
      recordFrom(n === undefined ? undefined : item(n)),
    );
    expect(MAXIMUM_ORIGINS_SHOWN).toBe(3);
    expect(originsOf(records)).toEqual({ shown: [item(7), item(3), item(5)], left: 1 });
    expect(originsOf([recordFrom()])).toEqual({ shown: [], left: 0 });
  });
});

describe("the text of the owner's words", () => {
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
    const text = originWordsText(
      [
        read([
          { n: 1, words: "Go on.", cut: 0 },
          { n: 0, words: "Keep the purpose with the work.", cut: 120 },
        ]),
      ],
      0,
      false,
    );
    expect(text).toBe(
      [
        "[Lervo room] The owner's words this work comes from, newest first; the first is the message it started from:",
        `- ${message(1)}, said ${at}:\nGo on.`,
        `- said ${at}:\nKeep the purpose with the work.\n(120 more characters not shown)`,
      ].join("\n"),
    );
  });

  it("names what it left out: beyond the bound, unreadable, and without an agent", () => {
    const text = originWordsText(
      [
        read([{ n: 1, words: "Go on.", cut: 0 }], {
          beyondBound: 2,
          unreadable: 1,
          unaddressed: 4,
        }),
      ],
      2,
      false,
    );
    expect(text).toContain(
      "Not shown: 2 earlier beyond the bound; 1 kept that did not read; 4 kept without the agent they went to.",
    );
    expect(text).toContain("[Lervo room] 2 more messages this work comes from are not shown.");
  });

  it("says each unknown with its code and never as no words", () => {
    for (const unknown of [
      "owner_words_not_kept",
      "owner_words_unreadable",
      "owner_words_unread",
    ] as const) {
      const text = originWordsText([{ origin: item(1), unknown, unreadable: 0 }], 0, false);
      expect(text).toMatch(
        new RegExp(
          `^\\[Lervo room\\] Lervo could not show the owner's words this work comes from \\(${message(1)}, ${unknown}\\): .+\\.$`,
          "u",
        ),
      );
    }
    expect(originWordsText([], 0, false)).toBeNull();
  });

  // ADR-0992: nothing shown would read as if the owner had said nothing.
  it("says the origin is unknown, with its code, before the words of the results", () => {
    const unknown =
      "[Lervo room] Lervo does not know which of the owner's messages this work comes from (owner_words_origin_unknown)";
    expect(originWordsText([], 0, true)).toContain(unknown);
    const text = originWordsText([read([{ n: 1, words: "Go on.", cut: 0 }])], 0, true)!;
    expect(text.startsWith(unknown)).toBe(true);
    expect(text).toContain(`- ${message(1)}, said ${at}:\nGo on.`);
  });

  it("takes only work an agent gave without a message for unknown", () => {
    const by = (kind: string, origin?: string) =>
      ({ ...recordFrom(origin), requester: { kind } }) as WorkRecord;
    expect(originUnknown(by("agent"))).toBe(true);
    expect(originUnknown(by("agent", item(1)))).toBe(false);
    expect(originUnknown(by("owner"))).toBe(false);
    expect(originUnknown(by("lervo"))).toBe(false);
    expect(originUnknown({ ...by("agent"), question: true })).toBe(false);
  });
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
    const turns = join(root, ".lervo/state/knowledge/instruction-capture/owner-turns");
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
    const store = join(root, ".lervo/state/knowledge/instruction-capture");
    await mkdir(store, { recursive: true });
    // The list of kept turns is a file where a directory belongs, so listing it fails.
    await writeFile(join(store, "owner-turns"), "not a directory");
    expect(await readOriginWords(root, item(1), new Date(at))).toEqual({
      origin: item(1),
      unknown: "owner_words_unreadable",
      unreadable: 0,
    });
  });
});
