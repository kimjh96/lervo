// ADR-0853: a confirmed break shows how its rule had reached the session before the act, from the
// time of the transcript line it starts at, and unknown wherever a record or that line is missing.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { agentInstructionSubject, sha256 } from "@lervo/repository-knowledge";
import {
  UNKNOWN_RULE_REACH,
  type TurnJudgmentEntry,
  type TurnJudgmentViolation,
} from "@lervo/repository-knowledge-runtime";
import { expect, it } from "vitest";

import { readRuleBreakReach } from "../src/rule-break-reach.js";
import { repository, required, sessionStart } from "./knowledge-delivery-fixture.js";

const HOUR = 60 * 60 * 1000;

async function fixture() {
  const root = await repository(31);
  await sessionStart(root, "startup");
  const now = new Date();
  const line = (at: number) =>
    `${JSON.stringify({ type: "assistant", timestamp: new Date(at).toISOString() })}\n`;
  const before = line(now.getTime() - HOUR);
  const path = join(root, "transcript.jsonl");
  await writeFile(path, `${before}${line(now.getTime() + 1000)}`);
  const violation = (at?: number) =>
    ({ ruleId: required, ...(at === undefined ? {} : { at }) }) as TurnJudgmentViolation;
  const read = (session: string, violations: TurnJudgmentViolation[], transcript = path) =>
    readRuleBreakReach({
      root,
      entries: [
        {
          at: now.toISOString(),
          provider: "claude",
          sessionDigest: sha256(session),
          violations,
          transcript: { path: transcript, start: 0, end: 1 },
        } as unknown as TurnJudgmentEntry,
      ],
      since: new Date(now.getTime() - 2 * HOUR),
      agentId: null,
      now: new Date(now.getTime() + 2000),
    });
  return { root, violation, read, second: Buffer.byteLength(before) };
}

it("shows the form that reached the session before the act's own line", async () => {
  const { violation, read, second } = await fixture();
  const [after, earlier] = [violation(second), violation(0)];
  const reach = await read("session-1", [after, earlier]);
  expect(reach.of(after)).toEqual({ lastForm: "full", heldInFull: true });
  // An act before the session's first record: nothing says what had reached it.
  expect(reach.of(earlier)).toEqual(UNKNOWN_RULE_REACH);
  expect(reach.deliveries).not.toBeNull();
});

it("shows unknown, never full, without a delivery record, a position, or the transcript", async () => {
  const { violation, read, second } = await fixture();
  const placed = violation(second);
  // A delivery record names owner rules only (ADR-0852, section 3).
  const own = agentInstructionSubject({
    agentId: "agt_noel",
    displayName: "Noel",
    instructionId: "ain_1",
    kind: "habit",
    text: "Keep it.",
  });
  const instruction = { ...placed, ruleId: own.ruleId };
  expect((await read("session-1", [instruction])).of(instruction)).toEqual(UNKNOWN_RULE_REACH);
  expect((await read("session-2", [placed])).of(placed)).toEqual(UNKNOWN_RULE_REACH);
  const unplaced = violation();
  expect((await read("session-1", [unplaced])).of(unplaced)).toEqual(UNKNOWN_RULE_REACH);
  expect((await read("session-1", [placed], "/nonexistent/t.jsonl")).of(placed)).toEqual(
    UNKNOWN_RULE_REACH,
  );
});
