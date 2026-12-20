import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  claimLineCheck,
  finishLineCheck,
  readSendBackRecord,
  type JudgedWords,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import { sendBackWithinHook } from "../src/rule-send-back-delivery.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const now = new Date("2026-12-20T09:00:00.000Z");
const session = { provider: "claude" as const, providerSessionId: "session-1" };
const RULE_TEXT = "Conversation language is Korean, without exception.";

/** A session whose line check found `quotes` broken in its transcript. */
async function sessionWithBreaks(quotes: string[]) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-send-back-delivery-"));
  roots.push(root);
  const transcriptPath = resolve(root, "session.jsonl");
  await writeFile(transcriptPath, "{}\n".repeat(10));
  const size = (await stat(transcriptPath)).size;
  if (quotes.length > 0) {
    const claim = await claimLineCheck(
      root,
      session,
      { path: transcriptPath, size, now },
      { waitMs: 200 },
    );
    const violations = quotes.map((quote) => ({ ruleId: "rule_language", quote }));
    const judged: JudgedWords = {
      source: "line_check",
      path: transcriptPath,
      range: { start: 0, end: size },
      subjects: new Map([["rule_language", RULE_TEXT]]),
      violations,
      send: violations,
      words: true,
      now,
    };
    await finishLineCheck(
      root,
      session,
      claim!,
      { end: size, unchecked: 0, judged },
      { waitMs: 200, now },
    );
  }
  await writeFile(transcriptPath, "{}\n".repeat(12));
  return {
    root,
    input: { ...session, evidenceRoot: root, transcriptPath, now },
    size: (await stat(transcriptPath)).size,
  };
}

describe("a tool call that delivers the session's send-backs (ADR-0854)", () => {
  it("denies one call with the rule and the words, and lets the next one run", async () => {
    const { root, input, size } = await sessionWithBreaks(["Now the diffs."]);
    const reason = await sendBackWithinHook(input, () => true);
    expect(reason).toContain("denied this one call");
    expect(reason).toContain(`Owner rule rule_language: "${RULE_TEXT}"`);
    expect(reason).toContain('Your words: "Now the diffs."');
    expect((await readSendBackRecord(root, session))?.sendBacks).toMatchObject([
      { deliveredAt: now.toISOString(), deliveredOffset: size, outcome: "pending" },
    ]);
    expect(await sendBackWithinHook(input, () => true)).toBeNull();
  });

  it("takes a delivery back when the hook stopped waiting before it answered", async () => {
    const { root, input } = await sessionWithBreaks(["Now the diffs."]);
    // The hook still waits when the record is read and changed, and no longer when it answers.
    let asked = 0;
    expect(await sendBackWithinHook(input, () => (asked += 1) <= 2)).toBeNull();
    const [item] = (await readSendBackRecord(root, session))!.sendBacks;
    expect(item!.deliveredAt).toBeUndefined();
    expect(item!.deliveredOffset).toBeUndefined();
    // So the next call delivers it.
    expect(await sendBackWithinHook(input, () => true)).toContain("Now the diffs.");
  });

  it("delivers nothing and writes nothing for a session with nothing to send back", async () => {
    const { root, input } = await sessionWithBreaks([]);
    expect(await sendBackWithinHook(input, () => true)).toBeNull();
    expect(await readdir(root)).toEqual(["session.jsonl"]);
  });

  it("delivers nothing for a transcript that is not there, and keeps it for a later call", async () => {
    const { root, input } = await sessionWithBreaks(["Now the diffs."]);
    expect(
      await sendBackWithinHook(
        { ...input, transcriptPath: resolve(root, "gone.jsonl") },
        () => true,
      ),
    ).toBeNull();
    expect((await readSendBackRecord(root, session))!.sendBacks[0]!.deliveredAt).toBeUndefined();
  });
});
