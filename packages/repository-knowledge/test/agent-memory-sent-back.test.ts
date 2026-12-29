import { describe, expect, it } from "vitest";

import {
  AGENT_MEMORY_TEXT_LIMIT,
  agentMemorySubjectIsKey,
  sentBackLessons,
  sentBackPaths,
} from "../src/index.js";

const itemId = `pli_${"c".repeat(24)}`;
const commit = "e".repeat(40);
const lessons = (reason: string) => sentBackLessons({ itemId, reviewed: null, commit, reason });
const words = (text: string) => text.replace(/^Sent back[^:]*: /u, "");

describe("what a review's reason becomes (ADR-0885)", () => {
  it("keeps a short reason as one lesson", () => {
    expect(lessons("Keep the last line.")).toEqual([
      {
        subject: expect.stringMatching(/^sent-back\/c{24}\/[0-9a-f]{8}$/u) as string,
        text: "Sent back at eeeeeeeee: Keep the last line.",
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

  describe("the files a reason is about", () => {
    const changed = ["apps/a/index.ts", "packages/b/index.ts", "apps/a/index.tsx", "docs/x.md"];
    const repository = [...changed, "packages/zzz.ts", "packages/c/index.ts", "apps/c/main.ts"];
    const about = (reason: string) => sentBackPaths(reason, { changed, repository });

    it("are the changed ones it names", () => {
      expect(about("`a/index.ts:12`를 고쳐요")).toEqual(["apps/a/index.ts"]);
      expect(about("index.ts의 갈래와 docs/x.md.")).toEqual([
        "apps/a/index.ts",
        "packages/b/index.ts",
        "docs/x.md",
      ]);
    });

    it("are the repository's when it names one outside the change", () => {
      expect(about("원인은 packages/zzz.ts:3이에요")).toEqual(["packages/zzz.ts"]);
      const readmes = { changed, repository: ["README.md", "apps/a/README.md"] };
      expect(sentBackPaths("README.md를 고쳐요", readmes)).toEqual(["README.md"]);
      expect(about("main.ts가 docs/x.md와 달라요")).toEqual(["apps/c/main.ts", "docs/x.md"]);
    });

    it("are the whole change only when it names no file of the repository", () => {
      expect(about("시험이 없어요")).toEqual(changed);
      expect(about("packages/gone.ts가 없어요")).toEqual(changed);
    });

    it("include one made after the change, beside the change when it is all the reason names", () => {
      const later = [...repository, "apps/a/fix.test.ts", "moved/main.ts", "moved/index.ts"];
      const files = { changed, repository, later };
      expect(sentBackPaths("고쳤고 fix.test.ts가 봐요", files)).toEqual([
        ...changed,
        "apps/a/fix.test.ts",
      ]);
      expect(sentBackPaths("docs/x.md와 fix.test.ts", files)).toEqual([
        "docs/x.md",
        "apps/a/fix.test.ts",
      ]);
      // The change also holds what it removed, which the repository no longer does.
      const removed = { ...files, changed: [...changed, "apps/a/removed.ts"] };
      expect(sentBackPaths("removed.ts를 되살려요", removed)).toEqual(["apps/a/removed.ts"]);
      // What the repository held at the change says first which file a name means.
      expect(sentBackPaths("main.ts를 고쳐요", files)).toEqual(["apps/c/main.ts"]);
      const other = { changed: ["docs/x.md"], repository, later: ["moved/index.ts"] };
      expect(sentBackPaths("index.ts를 고쳐요", other)).toEqual(["docs/x.md"]);
    });

    it("are not guessed from a name many files outside the change share, or a plain word", () => {
      const files = { changed: ["docs/x.md"], repository: [...repository, "tools/release"] };
      expect(sentBackPaths("index.ts를 고쳐요", files)).toEqual(["docs/x.md"]);
      expect(sentBackPaths("release 전에 고쳐요", files)).toEqual(["docs/x.md"]);
    });
  });
});
