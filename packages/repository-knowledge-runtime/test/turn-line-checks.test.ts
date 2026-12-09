// ADR-0744, "A line check at the next tool call": the host-private record of line checks never
// reads a check whose worker ended as kept, never writes over a record it cannot read, and keeps
// only the newest 7 days and 2,000 checks.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  MAXIMUM_TURN_LINE_CHECKS,
  readTurnLineChecks,
  TURN_LINE_CHECK_RECORD_PATH,
  TURN_LINE_CHECK_RETENTION_MS,
  TURN_LINE_CHECK_RUNNING_MS,
  TurnLineCheckRecordUnreadableError,
  updateTurnLineChecks,
  type TurnLineCheck,
} from "../src/turn-line-checks.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-line-checks-"));
  roots.push(root);
  return root;
}

const now = new Date("2026-12-09T12:00:00.000Z");
const at = (ms: number) => new Date(now.getTime() + ms).toISOString();

function check(checkId: string, startedAt: string, status: TurnLineCheck["status"]): TurnLineCheck {
  return {
    checkId,
    sessionDigest: "sha256:session",
    agentId: "agt_noel",
    ruleIds: ["rule_language"],
    startedAt,
    updatedAt: startedAt,
    status,
    turnKey: null,
    transcript: null,
    violations: [],
  };
}

const append = (root: string, checks: TurnLineCheck[], when = now) =>
  updateTurnLineChecks(root, (kept) => ({ checks: [...kept, ...checks], result: undefined }), {
    now: when,
    waitMs: 1_000,
  });

describe("the line check record (ADR-0744)", () => {
  it("holds no check while missing, and keeps what a write gave it with its denial", async () => {
    const root = await temporaryRoot();
    expect(await readTurnLineChecks(root, now)).toEqual({ status: "read", checks: [] });
    const judged: TurnLineCheck = {
      ...check("lck_judged", at(0), "judged"),
      turnKey: "turn-1",
      transcript: { start: 0, end: 2 },
      violations: [{ ruleId: "rule_language", kind: "message", index: 1, quote: "Now the diffs." }],
      deniedAt: at(1_000),
    };
    await append(root, [judged]);
    expect(await readTurnLineChecks(root, now)).toEqual({ status: "read", checks: [judged] });
  });

  it("reads a running check past its worker's time as unchecked, never as kept", async () => {
    const root = await temporaryRoot();
    await append(root, [check("lck_running", at(0), "running")]);
    const soon = await readTurnLineChecks(
      root,
      new Date(now.getTime() + TURN_LINE_CHECK_RUNNING_MS),
    );
    expect(soon.status === "read" && soon.checks[0]!.status).toBe("running");
    const later = await readTurnLineChecks(
      root,
      new Date(now.getTime() + TURN_LINE_CHECK_RUNNING_MS + 1),
    );
    expect(later.status === "read" && later.checks[0]).toMatchObject({
      status: "unchecked",
      reason: "worker_ended",
    });
  });

  it("never writes over a record it cannot read", async () => {
    const root = await temporaryRoot();
    const path = resolve(root, TURN_LINE_CHECK_RECORD_PATH);
    await mkdir(dirname(path), { recursive: true });
    for (const text of [
      "{ not json",
      JSON.stringify({ schemaVersion: 2, checks: [] }),
      JSON.stringify({ schemaVersion: 1, checks: [{ checkId: "lck_partial" }] }),
    ]) {
      await writeFile(path, text);
      expect(await readTurnLineChecks(root, now)).toEqual({ status: "unreadable" });
      await expect(append(root, [check("lck_new", at(0), "running")])).rejects.toBeInstanceOf(
        TurnLineCheckRecordUnreadableError,
      );
      expect(await readFile(path, "utf8")).toBe(text);
    }
  });

  it("keeps the newest 7 days and at most 2,000 checks, oldest first", async () => {
    const root = await temporaryRoot();
    const old = check("lck_old", at(-TURN_LINE_CHECK_RETENTION_MS - 1), "judged");
    const many = Array.from({ length: MAXIMUM_TURN_LINE_CHECKS + 1 }, (_, index) =>
      check(`lck_${index}`, at(-MAXIMUM_TURN_LINE_CHECKS + index), "judged"),
    );
    await append(root, [many[5]!, old, ...many.slice(0, 5), ...many.slice(6)]);
    const record = await readTurnLineChecks(root, now);
    if (record.status !== "read") throw new Error("unreadable");
    expect(record.checks).toHaveLength(MAXIMUM_TURN_LINE_CHECKS);
    expect(record.checks[0]!.checkId).toBe("lck_1");
    expect(record.checks.at(-1)!.checkId).toBe(`lck_${MAXIMUM_TURN_LINE_CHECKS}`);
    expect(record.checks.some((item) => item.checkId === "lck_old")).toBe(false);
  });

  it("drops a check that started more than 7 days ago even when far fewer than 2,000 are kept", async () => {
    const root = await temporaryRoot();
    await append(root, [
      check("lck_old", at(-TURN_LINE_CHECK_RETENTION_MS - 1), "judged"),
      check("lck_week", at(-TURN_LINE_CHECK_RETENTION_MS), "judged"),
      check("lck_new", at(0), "judged"),
    ]);
    const record = await readTurnLineChecks(root, now);
    expect(record.status === "read" && record.checks.map((item) => item.checkId)).toEqual([
      "lck_week",
      "lck_new",
    ]);
  });
});
