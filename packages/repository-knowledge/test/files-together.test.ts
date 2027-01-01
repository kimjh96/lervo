import { describe, expect, it } from "vitest";

import { forFilesTogether } from "../src/files-together.js";

const numbers = (count: number) => Array.from({ length: count }, (_, index) => index);

describe("files of one write", () => {
  it("handles every file once, several at once and never more than sixteen", async () => {
    const done: number[] = [];
    let working = 0;
    let most = 0;
    await forFilesTogether(numbers(64), async (item) => {
      working += 1;
      most = Math.max(most, working);
      await new Promise((settle) => setImmediate(settle));
      working -= 1;
      done.push(item);
    });
    expect(done.sort((left, right) => left - right)).toEqual(numbers(64));
    expect(most).toBe(16);
  });

  it("starts no other file after a failure, and answers only once those at work have ended", async () => {
    const started: number[] = [];
    const ended: number[] = [];
    const first = new Error("first");
    let letOthersEnd = () => {};
    const others = new Promise<void>((settle) => (letOthersEnd = settle));
    const answer = forFilesTogether(numbers(64), async (item) => {
      started.push(item);
      if (item === 3) throw first;
      await others;
      ended.push(item);
      if (item === 5) throw new Error("later");
    });
    let answered = false;
    void answer.catch(() => (answered = true));
    await new Promise((settle) => setImmediate(settle));
    expect(answered).toBe(false);
    letOthersEnd();
    await expect(answer).rejects.toBe(first);
    expect(started).toEqual(numbers(16));
    expect(ended).toHaveLength(15);
  });
});
