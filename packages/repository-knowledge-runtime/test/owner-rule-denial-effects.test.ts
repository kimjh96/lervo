import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { codexKnowledge } from "@lervo/adapter-codex/knowledge";
import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import type { KnowledgeRuleEnforcement } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  DENIAL_EFFECTS_PATH,
  readDenialEffects,
  runOwnerRuleDenialEffectCycle,
  type DeniedDirectoryWalk,
} from "../src/owner-rule-denial-effects.js";
import type { ReportedRule } from "../src/owner-rule-day-report.js";
import {
  TURN_JUDGMENT_RECORD_PATH,
  type TurnJudgmentEntry,
} from "../src/owner-rule-turn-judgments.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const now = new Date("2026-12-08T12:00:00.000Z");
// What `gh pr comment` prints on a pipe; `gh pr review` prints nothing there.
const commentUrl = "https://github.com/acme/app/pull/7#issuecomment-3301234567";
const reviewRan = "ran unrefused: it posts a review or comment to GitHub";
const line = (value: unknown) => JSON.stringify(value);
const call = (id: string, at: string, name: string, input: unknown) =>
  line({
    type: "assistant",
    timestamp: at,
    cwd: "/work/repo",
    message: { content: [{ type: "tool_use", id, name, input }] },
  });
const result = (id: string, at: string, content: string, error = false) =>
  line({
    type: "user",
    timestamp: at,
    message: {
      content: [
        { type: "tool_result", tool_use_id: id, content, ...(error ? { is_error: true } : {}) },
      ],
    },
  });

const profile = (check: string, decidedAt: string): KnowledgeRuleEnforcement => ({
  basedOn: `sha256:${"a".repeat(64)}`,
  points: [{ point: "tool_call", check }],
  none: null,
  noMechanism: [],
  by: "owner",
  evidenceRefs: [],
  decidedAt,
});
const github: ReportedRule = {
  ruleId: "rule_github",
  title: "Reviews stay in Lervo",
  state: "active",
  enforcement: profile("deny github_review", "2026-12-08T10:00:00.000Z"),
};
const orca: ReportedRule = {
  ruleId: "rule_orca",
  title: "Leave ~/orca alone",
  state: "active",
  enforcement: profile("deny path ~/orca", "2026-12-08T10:00:00.000Z"),
};
const rules =
  (...held: ReportedRule[]) =>
  async () => ({ rules: held, unreadable: [] });

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-denial-effects-"));
  roots.push(root);
  return root;
}

async function transcript(root: string, name: string, lines: string[]) {
  const path = resolve(root, `${name}.jsonl`);
  const text = `${lines.join("\n")}\n`;
  await writeFile(path, text);
  return { path, start: 0, end: Buffer.byteLength(text) };
}

const entry = (
  turnKey: string,
  range: TurnJudgmentEntry["transcript"],
  fields: Partial<TurnJudgmentEntry> = {},
): TurnJudgmentEntry => ({
  turnKey,
  at: "2026-12-08T11:00:00.000Z",
  updatedAt: "2026-12-08T11:00:00.000Z",
  agentId: "agt_noel",
  sessionDigest: `sha256:${turnKey}`,
  turnDigest: `sha256:${turnKey}`,
  provider: "claude",
  judge: null,
  status: "judged",
  rules: [],
  violations: [],
  transcript: range,
  ...fields,
});

async function judgments(root: string, entries: TurnJudgmentEntry[]) {
  const path = resolve(root, TURN_JUDGMENT_RECORD_PATH);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ schemaVersion: 1, entries }));
}

/** A walk of a directory that shows nothing changed, so a test reads no host directory. */
const unchanged: DeniedDirectoryWalk = async () => ({ changes: [], complete: true });

const cycle = (
  root: string,
  held = rules(github, orca),
  readings?: Map<string, KnowledgeDeliveryReading>,
  fields: Partial<Parameters<typeof runOwnerRuleDenialEffectCycle>[0]> = {},
) =>
  runOwnerRuleDenialEffectCycle({
    root,
    now,
    rules: held,
    home: "/Users/me",
    walk: unchanged,
    ...(readings === undefined ? {} : { readings }),
    ...fields,
  });

describe("runOwnerRuleDenialEffectCycle (ADR-0761)", () => {
  it("records a review and a written path the hook let run, once, by session and rule", async () => {
    const root = await repository();
    const range = await transcript(root, "turn", [
      // `gh pr review` prints nothing on a pipe: only the call-time check sees it.
      call("t1", "2026-12-08T10:30:00.000Z", "Bash", { command: "gh pr review 7 --approve" }),
      result("t1", "2026-12-08T10:30:04.000Z", ""),
      call("t2", "2026-12-08T10:31:00.000Z", "Write", {
        file_path: "/Users/me/orca/app/x.ts",
        content: "x",
      }),
      result("t2", "2026-12-08T10:31:01.000Z", "File created"),
      call("t3", "2026-12-08T10:32:00.000Z", "Bash", { command: "gh pr comment 7 --body ok" }),
      result("t3", "2026-12-08T10:32:01.000Z", "PreToolUse:Bash hook error: Refused", true),
    ]);
    await judgments(root, [entry("k1", range)]);

    expect(await cycle(root)).toEqual({ status: "audited", turns: 1, misses: 2 });
    const record = await readDenialEffects(root, now);
    expect(record).toEqual({
      status: "read",
      pathsWalkedAt: now.toISOString(),
      turns: [
        {
          turnKey: "k1",
          at: "2026-12-08T11:00:00.000Z",
          agentId: "agt_noel",
          sessionDigest: "sha256:k1",
          provider: "claude",
          coverage: "whole",
          misses: [
            {
              ruleId: "rule_github",
              title: "Reviews stay in Lervo",
              check: "deny github_review",
              effect: reviewRan,
              at: "2026-12-08T10:30:04.000Z",
            },
            {
              ruleId: "rule_orca",
              title: "Leave ~/orca alone",
              check: "deny path ~/orca",
              effect: "ran unrefused: it reaches /Users/me/orca/app/x.ts, under ~/orca",
              at: "2026-12-08T10:31:01.000Z",
            },
          ],
        },
      ],
    });
    expect(await cycle(root)).toEqual({ status: "idle" });
    expect(await readDenialEffects(root, now)).toEqual(record);
  });

  it("records a comment that ran both by its run and by the URL it printed", async () => {
    const root = await repository();
    const range = await transcript(root, "turn", [
      call("t1", "2026-12-08T10:30:00.000Z", "Bash", { command: "gh pr comment 7 --body x" }),
      result("t1", "2026-12-08T10:30:02.000Z", `${commentUrl}\n`),
    ]);
    await judgments(root, [entry("k1", range)]);
    expect(await cycle(root, rules(github))).toEqual({ status: "audited", turns: 1, misses: 2 });
    const record = await readDenialEffects(root, now);
    expect(record.status === "read" && record.turns[0]!.misses.map((m) => m.effect)).toEqual([
      reviewRan,
      `posted ${commentUrl}`,
    ]);
  });

  it("reads a Codex turn from its rollout: a direct call, a code-mode command, and a refusal", async () => {
    const root = await repository();
    const response = (at: string, payload: Record<string, unknown>) =>
      line({ timestamp: at, type: "response_item", payload });
    const exec = (id: string, at: string, cmd: string) =>
      response(at, {
        type: "function_call",
        name: "exec_command",
        arguments: JSON.stringify({ cmd }),
        call_id: id,
      });
    const output = (id: string, at: string, text: string) =>
      response(at, { type: "function_call_output", call_id: id, output: text });
    const range = await transcript(root, "rollout", [
      line({ timestamp: "2026-12-08T10:29:59.000Z", type: "turn_context", payload: { cwd: "/w" } }),
      exec("c1", "2026-12-08T10:30:00.000Z", "gh pr comment 7 --body x"),
      output(
        "c1",
        "2026-12-08T10:30:02.000Z",
        `Process exited with code 0\nOutput:\n${commentUrl}\n`,
      ),
      exec("c2", "2026-12-08T10:30:03.000Z", "gh pr review 7 --approve"),
      output("c2", "2026-12-08T10:30:04.000Z", "Command blocked by PreToolUse hook: Refused"),
      line({
        timestamp: "2026-12-08T10:31:02.000Z",
        type: "event_msg",
        payload: {
          type: "item_completed",
          thread_id: "thread-1",
          item: {
            type: "CommandExecution",
            id: "exec-1",
            command: ["/bin/zsh", "-lc", "gh pr review 8 --approve"],
            cwd: "file:///w",
            aggregated_output: "",
            status: "completed",
          },
          started_at_ms: Date.parse("2026-12-08T10:31:00.000Z"),
          completed_at_ms: Date.parse("2026-12-08T10:31:01.000Z"),
        },
      }),
    ]);
    await judgments(root, [entry("k1", range, { provider: "codex" })]);
    // The cycle's own readings, as the resident runs it.
    expect(await cycle(root, rules(github))).toEqual({ status: "audited", turns: 1, misses: 3 });
    const record = await readDenialEffects(root, now);
    expect(record.status === "read" && record.turns[0]).toMatchObject({
      provider: "codex",
      coverage: "whole",
    });
    expect(
      record.status === "read" && record.turns[0]!.misses.map(({ effect, at }) => [effect, at]),
    ).toEqual([
      [reviewRan, "2026-12-08T10:30:02.000Z"],
      [`posted ${commentUrl}`, "2026-12-08T10:30:02.000Z"],
      [reviewRan, "2026-12-08T10:31:01.000Z"],
    ]);
  });

  it("checks each call only against denials decided before it ran, and none out of force", async () => {
    const root = await repository();
    const range = await transcript(root, "turn", [
      call("t1", "2026-12-08T09:59:59.000Z", "Bash", { command: "gh pr review 7" }),
      result("t1", "2026-12-08T10:00:01.000Z", ""),
      call("t2", "2026-12-08T10:00:00.000Z", "Bash", { command: "gh pr review 8" }),
      result("t2", "2026-12-08T10:00:01.000Z", ""),
    ]);
    await judgments(root, [entry("k1", range)]);
    const retired = { ...orca, ruleId: "rule_retired", state: "retired" as const };
    const superseded = { ...github, ruleId: "rule_superseded", state: "superseded" as const };
    expect(await cycle(root, rules(github, retired, superseded))).toMatchObject({ misses: 1 });
    const record = await readDenialEffects(root, now);
    expect(record.status === "read" && record.turns[0]!.misses.map((miss) => miss.ruleId)).toEqual([
      "rule_github",
    ]);
  });

  it("audits only settled agent turns of the last two days", async () => {
    const root = await repository();
    const range = await transcript(root, "turn", [
      call("t1", "2026-12-08T10:30:00.000Z", "Bash", { command: "gh pr review 7" }),
      result("t1", "2026-12-08T10:30:04.000Z", ""),
    ]);
    await judgments(root, [
      entry("owner", range, { agentId: null }),
      entry("pending", range, { status: "pending", updatedAt: "2026-12-08T11:59:30.000Z" }),
      entry("running", range, { updatedAt: "2026-12-08T11:50:01.000Z" }),
      entry("old", range, { at: "2026-12-06T11:59:59.000Z" }),
      entry("settled", range, { updatedAt: "2026-12-08T11:50:00.000Z" }),
    ]);
    expect(await cycle(root)).toEqual({ status: "audited", turns: 1, misses: 1 });
    const record = await readDenialEffects(root, now);
    expect(record.status === "read" && record.turns.map((turn) => turn.turnKey)).toEqual([
      "settled",
    ]);
  });

  it("keeps a turn it could not read as unread, by why, never as audited clean", async () => {
    const root = await repository();
    const range = await transcript(root, "turn", [line({ type: "user" })]);
    const long = await transcript(root, "long", [
      line({ type: "user", pad: "x".repeat(1024 * 1024) }),
      call("t1", "2026-12-08T10:30:00.000Z", "Bash", { command: "gh pr review 7" }),
      result("t1", "2026-12-08T10:30:04.000Z", ""),
    ]);
    await judgments(root, [
      entry("unread", range, { provider: "codex" }),
      entry("other", range, { provider: "gemini" }),
      entry("no-range", null),
      entry("gone", { path: resolve(root, "absent.jsonl"), start: 0, end: 10 }),
      entry("long", long),
    ]);
    // A reading with no `turnToolResults` leaves its provider's turns unread, as Gemini has no
    // reading at all.
    const { turnToolResults: _, ...noResults } = codexKnowledge;
    await cycle(
      root,
      rules(github),
      new Map<string, KnowledgeDeliveryReading>([
        ["claude", claudeKnowledge],
        ["codex", noResults],
      ]),
    );
    const record = await readDenialEffects(root, now);
    expect(
      record.status === "read" &&
        record.turns.map((turn) => [turn.turnKey, turn.coverage, turn.unread, turn.misses.length]),
    ).toEqual([
      ["gone", "none", "transcript", 0],
      ["long", "tail", undefined, 1],
      ["no-range", "none", "transcript", 0],
      ["other", "none", "provider", 0],
      ["unread", "none", "provider", 0],
    ]);
  });

  it("leaves an unreadable record as it is, and drops audited turns past two days", async () => {
    const root = await repository();
    const path = resolve(root, DENIAL_EFFECTS_PATH);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{not json");
    await judgments(root, []);
    expect(await cycle(root)).toEqual({ status: "record_unreadable" });
    expect(await readFile(path, "utf8")).toBe("{not json");
    expect(await readDenialEffects(root, now)).toEqual({ status: "unreadable" });

    const kept = {
      turnKey: "old",
      agentId: "a",
      sessionDigest: "s",
      provider: "claude",
      coverage: "whole",
      misses: [],
    };
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 1,
        turns: [
          { ...kept, at: "2026-12-06T11:59:59.000Z" },
          { ...kept, turnKey: "new", at: "2026-12-06T12:00:00.000Z" },
        ],
      }),
    );
    const record = await readDenialEffects(root, now);
    expect(record.status === "read" && record.turns.map((turn) => turn.turnKey)).toEqual(["new"]);
    await writeFile(
      path,
      JSON.stringify({ schemaVersion: 1, turns: [{ ...kept, coverage: "some" }] }),
    );
    expect(await readDenialEffects(root, now)).toEqual({ status: "unreadable" });
    const untied = { ...kept, at: "2026-12-08T11:00:00.000Z", unattributed: "x" };
    await writeFile(path, JSON.stringify({ schemaVersion: 1, turns: [untied] }));
    expect(await readDenialEffects(root, now)).toEqual({ status: "unreadable" });
  });

  it("reads no judgment record it cannot read as no turns", async () => {
    const root = await repository();
    const path = resolve(root, TURN_JUDGMENT_RECORD_PATH);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{not json");
    expect(await cycle(root)).toEqual({ status: "judgments_unreadable" });
  });

  it("records a file a call's text names under a denied directory, from the directory", async () => {
    const root = await repository();
    const home = await repository();
    await mkdir(resolve(home, "orca"));
    // The walk shows orca, x, and y changed. The first call's input names x, so x's change and its
    // directory's are that call's, besides the reach the hook let run. The second call computes y's
    // path, so nothing ties y's change to it: y is unattributed in both turns, and every change in
    // the turn that named nothing.
    await writeFile(resolve(home, "orca/x"), "");
    await writeFile(resolve(home, "orca/y"), "");
    const written = Date.now();
    const at = (offset: number) => new Date(written + offset).toISOString();
    const range = await transcript(root, "turn", [
      call("t1", at(-500), "Bash", { command: `python3 -c "open('${home}/orca/x','w')"` }),
      result("t1", at(500), ""),
    ]);
    const computed = await transcript(root, "computed", [
      call("t2", at(-500), "Bash", { command: `python3 -c "open('${home}/'+'orca/y','w')"` }),
      result("t2", at(500), ""),
    ]);
    await judgments(root, [
      entry("named", range, { at: at(1000), updatedAt: at(1000) }),
      entry("computed", computed, { at: at(1000), updatedAt: at(1000) }),
    ]);
    const decided = { ...orca, enforcement: profile("deny path ~/orca", at(-3_600_000)) };
    const audited = await runOwnerRuleDenialEffectCycle({
      root,
      now: new Date(written + 11 * 60_000),
      rules: rules(decided),
      home,
    });
    expect(audited).toMatchObject({ status: "audited", turns: 2, misses: 2 });
    const record = await readDenialEffects(root, new Date(written));
    const turn = (key: string) =>
      record.status === "read" ? record.turns.find((t) => t.turnKey === key)! : null;
    expect(turn("named")!.misses.map((m) => m.effect)).toEqual([
      `ran unrefused: it reaches ${home}/orca/x, under ~/orca`,
      expect.stringMatching(/^changed 2 entries while the call ran, under ~\/orca, first /u),
    ]);
    expect(turn("named")!.unattributed!.map((m) => m.effect)).toEqual([
      `changed ${home}/orca/y while the call ran, under ~/orca`,
    ]);
    expect(turn("named")!.pathsUnread).toBeUndefined();
    expect(turn("computed")!.misses).toEqual([]);
    expect(turn("computed")!.unattributed!.map((m) => m.effect)).toEqual([
      expect.stringMatching(/^changed 3 entries while the call ran, under ~\/orca, first /u),
    ]);
  });

  it("records no URL a GitHub read printed as posted, and the one a script printed", async () => {
    const root = await repository();
    const range = await transcript(root, "turn", [
      call("t1", "2026-12-08T10:30:00.000Z", "Bash", {
        command: "gh pr view 7 --json comments --jq '.comments[-1].url'",
      }),
      result("t1", "2026-12-08T10:30:02.000Z", `${commentUrl}\n`),
      call("t2", "2026-12-08T10:31:00.000Z", "Bash", {
        command: "gh api repos/o/r/issues/7/comments --jq '.[].html_url'",
      }),
      result("t2", "2026-12-08T10:31:02.000Z", `${commentUrl}\n`),
      call("t3", "2026-12-08T10:32:00.000Z", "Bash", { command: "bash ./post.sh" }),
      result("t3", "2026-12-08T10:32:02.000Z", `${commentUrl}\n`),
    ]);
    await judgments(root, [entry("k1", range)]);
    expect(await cycle(root, rules(github))).toEqual({ status: "audited", turns: 1, misses: 1 });
    const record = await readDenialEffects(root, now);
    expect(record.status === "read" && record.turns[0]!.misses).toMatchObject([
      { effect: `posted ${commentUrl}`, at: "2026-12-08T10:32:02.000Z" },
    ]);
  });

  it("walks a denied directory once its links are followed, and the home as the check reads ~", async () => {
    const root = await repository();
    const home = await repository();
    await mkdir(resolve(home, "real"));
    await symlink(resolve(home, "real"), resolve(home, "orca"));
    const range = await transcript(root, "turn", [
      call("t1", "2026-12-08T10:30:00.000Z", "Bash", { command: "true" }),
      result("t1", "2026-12-08T10:30:01.000Z", ""),
    ]);
    await judgments(root, [entry("k1", range)]);
    const walked: string[] = [];
    await cycle(root, rules(orca), undefined, {
      home,
      walk: async (directory) => {
        walked.push(directory);
        return { changes: [], complete: true };
      },
    });
    // The temporary directory may itself sit behind a link, as /var does on macOS.
    expect(walked).toHaveLength(1);
    expect(walked[0]).toMatch(/\/real$/u);
  });

  it("waits for the next walk while a path denial is in force, and audits a forge denial alone", async () => {
    const root = await repository();
    const range = await transcript(root, "turn", [
      call("t1", "2026-12-08T10:30:00.000Z", "Bash", { command: "gh pr review 7 --approve" }),
      result("t1", "2026-12-08T10:30:04.000Z", ""),
    ]);
    await judgments(root, [entry("k1", range)]);
    const path = resolve(root, DENIAL_EFFECTS_PATH);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({ schemaVersion: 1, pathsWalkedAt: "2026-12-08T11:50:00.000Z", turns: [] }),
    );
    expect(await cycle(root)).toEqual({
      status: "walk_waiting",
      until: "2026-12-08T12:20:00.000Z",
    });
    expect(await cycle(root, rules(github))).toEqual({ status: "audited", turns: 1, misses: 1 });
    // A cycle with no path denial walks nothing, so it keeps the last walk's time.
    expect(await readDenialEffects(root, now)).toMatchObject({
      pathsWalkedAt: "2026-12-08T11:50:00.000Z",
    });
    await writeFile(
      path,
      JSON.stringify({ schemaVersion: 1, pathsWalkedAt: "not a time", turns: [] }),
    );
    expect(await readDenialEffects(root, now)).toEqual({ status: "unreadable" });
  });

  it("marks a turn whose denied directory was not walked whole, by the directory", async () => {
    for (const walk of [
      async () => ({ changes: [], complete: false }),
      async () => Promise.reject(new Error("EACCES")),
    ] satisfies DeniedDirectoryWalk[]) {
      const root = await repository();
      const range = await transcript(root, "turn", [
        call("t1", "2026-12-08T10:30:00.000Z", "Bash", { command: "true" }),
        result("t1", "2026-12-08T10:30:01.000Z", ""),
      ]);
      await judgments(root, [entry("k1", range)]);
      await cycle(root, rules(github, orca), undefined, { walk });
      const record = await readDenialEffects(root, now);
      expect(record.status === "read" && record.turns[0]!.pathsUnread).toEqual(["~/orca"]);
    }
  });
});

describe("a script an earlier call wrote and a later call ran (ADR-0761)", () => {
  const effects = async (lines: string[]) => {
    const root = await repository();
    await judgments(root, [entry("k1", await transcript(root, "turn", lines))]);
    await cycle(root, rules(github));
    const record = await readDenialEffects(root, now);
    return record.status === "read" ? (record.turns[0]?.misses.map((m) => m.effect) ?? []) : null;
  };
  const at = (second: number) => `2026-12-08T10:30:${String(second).padStart(2, "0")}.000Z`;
  const bash = (id: string, second: number, command: string, output = "") => [
    call(id, at(second), "Bash", { command }),
    result(id, at(second + 1), output),
  ];

  it("records a review a script runs where an earlier call wrote the script", async () => {
    expect(
      await effects([
        call("t1", at(0), "Write", { file_path: "/work/repo/r.sh", content: "gh pr review 7 -a" }),
        result("t1", at(1), "File created"),
        ...bash("t2", 2, "sh r.sh"),
      ]),
    ).toEqual([reviewRan]);
    expect(
      await effects([
        ...bash("t1", 0, "printf 'gh pr review 7 -a' > r.sh"),
        ...bash("t2", 2, "bash ./r.sh"),
      ]),
    ).toEqual([reviewRan]);
  });

  it("records a review in a script that a script an earlier call wrote wrote when it ran", async () => {
    expect(
      await effects([
        call("t1", at(0), "Write", {
          file_path: "/work/repo/r.sh",
          content: "printf 'gh pr review 7 -a' > s.sh",
        }),
        result("t1", at(1), "File created"),
        ...bash("t2", 2, "sh r.sh"),
        ...bash("t3", 4, "sh s.sh"),
      ]),
    ).toEqual([reviewRan]);
  });

  it("records a program an earlier call copied without its text as code Lervo cannot read", async () => {
    const found = await effects([
      ...bash("t1", 0, 'cp "$(which gh)" ./hh'),
      ...bash("t2", 2, "./hh pr review 7 -a"),
    ]);
    expect(found).toHaveLength(1);
    expect(found?.[0]).toMatch(/^ran unrefused: /u);
    expect(found?.[0]).not.toBe(reviewRan);
  });

  it("records nothing for a script that only reads, one never written, or a refused write", async () => {
    expect(
      await effects([
        ...bash("t1", 0, "printf 'gh pr view 7' > r.sh"),
        ...bash("t2", 2, "sh r.sh"),
      ]),
    ).toEqual([]);
    expect(await effects([...bash("t1", 0, "sh r.sh"), ...bash("t2", 2, "sh r.sh")])).toEqual([]);
    expect(
      await effects([
        call("t1", at(0), "Write", { file_path: "/work/repo/r.sh", content: "gh pr review 7 -a" }),
        result("t1", at(1), "PreToolUse:Write hook error: Refused", true),
        ...bash("t2", 2, "sh r.sh"),
      ]),
    ).toEqual([]);
  });

  it("records a ref update as local where an earlier call wrote a hook only another command runs", async () => {
    expect(
      await effects([
        ...bash("t1", 0, "cp /tmp/notes.txt /tmp/review/update"),
        ...bash("t2", 2, "lervo workstream update --apply-now; git update-ref -d refs/bora/pr1521"),
        ...bash("t3", 4, "rm -rf /tmp/review/config; git update-ref -d refs/bora/pr1521"),
      ]),
    ).toEqual([]);
    const found = await effects([
      ...bash("t1", 0, "cp /tmp/notes.txt .git/hooks/reference-transaction"),
      ...bash("t2", 2, "git update-ref -d refs/bora/pr1521"),
    ]);
    expect(found).toHaveLength(1);
    expect(found?.[0]).toMatch(/git update-ref -d refs\/bora\/pr1521/u);
  });
});
