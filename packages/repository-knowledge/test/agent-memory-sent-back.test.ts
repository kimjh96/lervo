import { describe, expect, it } from "vitest";

import {
  AGENT_MEMORY_TEXT_LIMIT,
  agentMemorySubjectIsKey,
  sentBackLessons,
  sentBackPaths,
} from "../src/index.js";

const itemId = `pli_${"c".repeat(24)}`;
const commit = "e".repeat(40);
const lessons = (reason: string) => sentBackLessons({ itemId, commit, reason });
const words = (text: string) => text.replace(/^A review sent this back[^:]*: /u, "");

describe("what a review's reason becomes (ADR-0885)", () => {
  it("keeps a short reason as one lesson", () => {
    expect(lessons("Keep the last line.")).toEqual([
      {
        subject: expect.stringMatching(/^sent-back\/c{24}\/[0-9a-f]{8}$/u) as string,
        text: "A review sent this back at eeeeeeeee: Keep the last line.",
      },
    ]);
  });

  it("keeps a longer one whole, cut between sentences, in parts that say their order", () => {
    const reason = Array.from({ length: 30 }, (_, at) => `고칠 것 ${at}번은 파일이에요.`).join(
      "\n",
    );
    const kept = lessons(reason.repeat(3));
    expect(kept.length).toBeGreaterThan(1);
    expect(kept.map(({ text }) => words(text)).join(" ")).toBe(
      reason.repeat(3).replace(/\s+/gu, " "),
    );
    for (const [index, { subject, text }] of kept.entries()) {
      expect(agentMemorySubjectIsKey(subject)).toBe(true);
      expect(text).toContain(`(${index + 1}/${kept.length})`);
      expect([...text].length).toBeLessThanOrEqual(AGENT_MEMORY_TEXT_LIMIT);
      expect(text.endsWith(".")).toBe(true);
    }
  });

  it("says how much of a reason past the last part was not kept", () => {
    const kept = lessons("가".repeat(4_000));
    expect(kept).toHaveLength(4);
    const [, omitted] = /\[(\d+) more characters not kept\]$/u.exec(kept.at(-1)!.text)!;
    const held = kept.map(({ text }) => text.replace(/[^가]/gu, "").length);
    expect(held.reduce((sum, count) => sum + count, 0) + Number(omitted)).toBe(4_000);
    for (const { text } of kept)
      expect([...text].length).toBeLessThanOrEqual(AGENT_MEMORY_TEXT_LIMIT);
  });

  it("is about the changed files the reason names, else all of them", () => {
    const changed = ["apps/a/index.ts", "packages/b/index.ts", "apps/a/index.tsx", "docs/x.md"];
    expect(sentBackPaths("`a/index.ts:12`를 고쳐요", changed)).toEqual(["apps/a/index.ts"]);
    expect(sentBackPaths("index.ts의 갈래와 docs/x.md.", changed)).toEqual([
      "apps/a/index.ts",
      "packages/b/index.ts",
      "docs/x.md",
    ]);
    expect(sentBackPaths("시험이 없어요", changed)).toEqual(changed);
  });
});
