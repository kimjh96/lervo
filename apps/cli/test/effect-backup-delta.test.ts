import { createHash } from "node:crypto";

import { expect, it } from "vitest";

import { applyDelta, encodeDelta } from "../src/effect-backup-delta.js";

/** Repeatable bytes, so a failing case is the same on every run. */
function bytes(seed: string, length: number): Buffer {
  const parts: Buffer[] = [];
  for (let index = 0; index * 32 < length; index += 1)
    parts.push(createHash("sha256").update(`${seed}:${index}`).digest());
  return Buffer.concat(parts).subarray(0, length);
}

const base = bytes("base", 100_000);
const cases: Record<string, [base: Buffer, target: Buffer]> = {
  "both empty": [Buffer.alloc(0), Buffer.alloc(0)],
  "an empty base": [Buffer.alloc(0), base],
  "an empty target": [base, Buffer.alloc(0)],
  "the same content": [base, base],
  "content shorter than one block": [Buffer.from("before"), Buffer.from("after")],
  "unrelated content": [base, bytes("other", 70_001)],
  "one repeated byte": [Buffer.alloc(50_000, 7), Buffer.alloc(49_999, 7)],
  "an insertion": [
    base,
    Buffer.concat([base.subarray(0, 40_003), bytes("new", 77), base.subarray(40_003)]),
  ],
  "a deletion": [base, Buffer.concat([base.subarray(0, 10_001), base.subarray(10_100)])],
  "moved halves": [base, Buffer.concat([base.subarray(50_001), base.subarray(0, 50_001)])],
};

it.each(Object.entries(cases))("gives the target back for %s", (_name, [from, target]) => {
  expect(applyDelta(from, encodeDelta(from, target)).equals(target)).toBe(true);
});

it("gives the target back after many scattered edits", () => {
  for (let round = 0; round < 40; round += 1) {
    const random = bytes(`round ${round}`, 200);
    let target: Buffer = base;
    for (let edit = 0; edit < 20; edit += 1) {
      const at = random.readUInt32LE(edit * 8) % target.length;
      const removed = random[edit * 8 + 4]!;
      const inserted = bytes(`edit ${round}:${edit}`, random[edit * 8 + 5]!);
      target = Buffer.concat([target.subarray(0, at), inserted, target.subarray(at + removed)]);
    }
    const delta = encodeDelta(base, target);
    expect(applyDelta(base, delta).equals(target)).toBe(true);
    // 20 edits of at most 255 bytes each, against 100,000 bytes that cannot be compressed.
    expect(delta.length).toBeLessThan(10_000);
  }
});
