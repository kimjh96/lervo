import { appendFile, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  OWNER_RULE_EVIDENCE_MAXIMUM_CHARACTERS,
  OWNER_RULE_UNKNOWN_REASON_MAXIMUM_CHARACTERS,
  OWNER_RULE_POINT_RESULTS_DIRECTORY,
  readOwnerRulePointResults,
  recordOwnerRulePointResult,
  type OwnerRulePointResult,
} from "../src/owner-rule-point-results.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function root(): Promise<string> {
  const made = await mkdtemp(resolve(tmpdir(), "lervo-rule-points-"));
  roots.push(made);
  return made;
}

const refused = (at: string, ruleId = "rule_reviews"): OwnerRulePointResult => ({
  at,
  ruleId,
  point: "tool_call",
  outcome: "refused",
  check: "deny github_review",
  provider: "claude",
  sessionDigest: `sha256:${"s".repeat(64)}`,
  agentId: "agt_noel",
});

describe("the owner rule point result record (ADR-0743)", () => {
  it("appends each result to its UTC day's owner-only file and reads one day back", async () => {
    const at = await root();
    await recordOwnerRulePointResult(at, refused("2026-12-06T23:59:59.000Z"));
    await recordOwnerRulePointResult(at, refused("2026-12-06T10:00:00.000Z", "rule_titles"));
    await recordOwnerRulePointResult(at, refused("2026-12-07T00:00:00.000Z"));
    const directory = resolve(at, OWNER_RULE_POINT_RESULTS_DIRECTORY);
    expect((await readdir(directory)).sort()).toEqual(["2026-12-06.jsonl", "2026-12-07.jsonl"]);
    expect((await stat(resolve(directory, "2026-12-06.jsonl"))).mode & 0o777).toBe(0o600);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect(await readOwnerRulePointResults(at, "2026-12-06")).toEqual({
      results: [
        refused("2026-12-06T23:59:59.000Z"),
        refused("2026-12-06T10:00:00.000Z", "rule_titles"),
      ],
      skipped: 0,
    });
    // A day with no file has no results; it is not unreadable.
    expect(await readOwnerRulePointResults(at, "2026-12-01")).toEqual({ results: [], skipped: 0 });
  });

  it("removes the days past the retention when a new day starts, and only day files", async () => {
    const at = await root();
    const directory = resolve(at, OWNER_RULE_POINT_RESULTS_DIRECTORY);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    for (const name of ["2026-11-28.jsonl", "2026-11-29.jsonl", "notes.txt"])
      await writeFile(resolve(directory, name), "");
    await recordOwnerRulePointResult(at, refused("2026-12-07T01:00:00.000Z"));
    // Eight days kept before 2026-12-07: 2026-11-29 stays, 2026-11-28 goes.
    expect((await readdir(directory)).sort()).toEqual([
      "2026-11-29.jsonl",
      "2026-12-07.jsonl",
      "notes.txt",
    ]);
    // A second result the same day removes nothing more.
    await writeFile(resolve(directory, "2026-01-01.jsonl"), "");
    await recordOwnerRulePointResult(at, refused("2026-12-07T02:00:00.000Z"));
    expect(await readdir(directory)).toContain("2026-01-01.jsonl");
  });

  it("skips and counts a line that does not read or names another day", async () => {
    const at = await root();
    await recordOwnerRulePointResult(at, refused("2026-12-06T01:00:00.000Z"));
    const file = resolve(at, OWNER_RULE_POINT_RESULTS_DIRECTORY, "2026-12-06.jsonl");
    await appendFile(
      file,
      [
        "{not json",
        JSON.stringify({ ...refused("2026-12-06T02:00:00.000Z"), point: "turn_words" }),
        JSON.stringify({ ...refused("2026-12-06T02:00:00.000Z"), outcome: "allowed" }),
        JSON.stringify(refused("2026-12-05T02:00:00.000Z")),
        "",
      ].join("\n"),
    );
    expect(await readOwnerRulePointResults(at, "2026-12-06")).toEqual({
      results: [refused("2026-12-06T01:00:00.000Z")],
      skipped: 4,
    });
  });

  it("counts one result per rule, point, and subject, the last one written", async () => {
    const at = await root();
    const verdict = (
      outcome: OwnerRulePointResult["outcome"],
      extra: Partial<OwnerRulePointResult> = {},
    ): OwnerRulePointResult => ({
      ...refused("2026-12-06T01:00:00.000Z"),
      point: "review",
      check: "the reviewer reads the diff",
      outcome,
      subject: "work:pli_1@abc",
      ...extra,
    });
    const written = [
      verdict("violated"),
      // Another rule, point, or subject is another result, even with the same other parts.
      verdict("kept", { ruleId: "rule_titles" }),
      verdict("kept", { point: "ci", subject: "work:pli_1@abc" }),
      verdict("kept", { subject: "work:pli_1@def" }),
      // A result without a subject is never folded into another.
      refused("2026-12-06T02:00:00.000Z"),
      refused("2026-12-06T02:00:00.000Z"),
      // The verdict given again on the same work replaces the first.
      verdict("kept"),
    ];
    for (const entry of written) await recordOwnerRulePointResult(at, entry);
    expect(await readOwnerRulePointResults(at, "2026-12-06")).toEqual({
      results: written.slice(1),
      skipped: 0,
    });
  });

  it("keeps a review's evidence, and skips a line whose evidence is empty, too long, or not text", async () => {
    const at = await root();
    const file = resolve(at, OWNER_RULE_POINT_RESULTS_DIRECTORY, "2026-12-06.jsonl");
    await mkdir(resolve(file, ".."), { recursive: true });
    const base = refused("2026-12-06T01:00:00.000Z");
    const longest = "x".repeat(OWNER_RULE_EVIDENCE_MAXIMUM_CHARACTERS);
    const kept = { ...base, point: "review", outcome: "untouched", evidence: longest };
    await writeFile(
      file,
      [
        JSON.stringify({ ...kept, evidence: "" }),
        JSON.stringify({ ...kept, evidence: `${longest}x` }),
        JSON.stringify({ ...kept, evidence: 7 }),
        JSON.stringify(kept),
      ].join("\n"),
    );
    expect(await readOwnerRulePointResults(at, "2026-12-06")).toEqual({
      results: [kept],
      skipped: 3,
    });
  });

  it("keeps an unknown result with its reason, and skips one without, or a reason elsewhere", async () => {
    const at = await root();
    const file = resolve(at, OWNER_RULE_POINT_RESULTS_DIRECTORY, "2026-12-06.jsonl");
    await mkdir(resolve(file, ".."), { recursive: true });
    const reason = "w".repeat(OWNER_RULE_UNKNOWN_REASON_MAXIMUM_CHARACTERS);
    const base = { ...refused("2026-12-06T01:00:00.000Z"), point: "review" };
    const unknown = { ...base, outcome: "unknown", reason };
    await writeFile(
      file,
      [
        JSON.stringify({ ...base, outcome: "unknown" }),
        JSON.stringify({ ...unknown, reason: "" }),
        JSON.stringify({ ...unknown, reason: `${reason}w` }),
        JSON.stringify({ ...unknown, outcome: "kept" }),
        JSON.stringify(unknown),
      ].join("\n"),
    );
    expect(await readOwnerRulePointResults(at, "2026-12-06")).toEqual({
      results: [unknown],
      skipped: 4,
    });
  });

  it("skips a line whose subject is empty, too long, or not text", async () => {
    const at = await root();
    const file = resolve(at, OWNER_RULE_POINT_RESULTS_DIRECTORY, "2026-12-06.jsonl");
    await mkdir(resolve(file, ".."), { recursive: true });
    const base = refused("2026-12-06T01:00:00.000Z");
    const kept = { ...base, outcome: "kept", subject: "x".repeat(200) };
    await writeFile(
      file,
      [
        JSON.stringify({ ...base, subject: "" }),
        JSON.stringify({ ...base, subject: "x".repeat(201) }),
        JSON.stringify({ ...base, subject: 7 }),
        JSON.stringify(kept),
        "",
      ].join("\n"),
    );
    expect(await readOwnerRulePointResults(at, "2026-12-06")).toEqual({
      results: [kept],
      skipped: 3,
    });
  });

  it("reads a day's file that is not a file as unreadable and refuses to write to it", async () => {
    const at = await root();
    const file = resolve(at, OWNER_RULE_POINT_RESULTS_DIRECTORY, "2026-12-06.jsonl");
    await mkdir(file, { recursive: true });
    expect(await readOwnerRulePointResults(at, "2026-12-06")).toBe("unreadable");
    await expect(
      recordOwnerRulePointResult(at, refused("2026-12-06T01:00:00.000Z")),
    ).rejects.toMatchObject({ code: "private_state_file_invalid" });
  });
});
