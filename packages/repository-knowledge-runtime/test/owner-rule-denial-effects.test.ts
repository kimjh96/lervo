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
import { TURN_LINE_BYTES } from "../src/turn-transcript-chunks.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const now = new Date("2026-12-08T12:00:00.000Z");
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
/** A rule whose denial ADR-0808 retired: no call breaks it, so the audit holds it to nothing. */
const github: ReportedRule = {
  ruleId: "rule_github",
  title: "Reviews stay in Lervo",
  state: "active",
  scope: { paths: [], roles: [], phases: [], actions: [] },
  enforcement: profile("deny github_review", "2026-12-08T10:00:00.000Z"),
};
const orca: ReportedRule = {
  ruleId: "rule_orca",
  title: "Leave ~/orca alone",
  state: "active",
  scope: { paths: [], roles: [], phases: [], actions: [] },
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

/** A call that writes under the denied directory, and what the audit says of it. */
const orcaWrite = (id: string, at: string) =>
  call(id, at, "Write", { file_path: "/Users/me/orca/app/x.ts", content: "x" });
const reached = "ran unrefused: it reaches /Users/me/orca/app/x.ts, under ~/orca";

describe("runOwnerRuleDenialEffectCycle (ADR-0761, as ADR-0808 amends it)", () => {
  it("records a written path the hook let run, once, by session and rule", async () => {
    const root = await repository();
    const range = await transcript(root, "turn", [
      // A retired denial holds no call: its review is the turn judge's to read.
      call("t1", "2026-12-08T10:30:00.000Z", "Bash", { command: "gh pr review 7 --approve" }),
      result("t1", "2026-12-08T10:30:04.000Z", ""),
      orcaWrite("t2", "2026-12-08T10:31:00.000Z"),
      result("t2", "2026-12-08T10:31:01.000Z", "File created"),
      orcaWrite("t3", "2026-12-08T10:32:00.000Z"),
      result("t3", "2026-12-08T10:32:01.000Z", "PreToolUse:Write hook error: Refused", true),
    ]);
    await judgments(root, [entry("k1", range)]);

    expect(await cycle(root)).toEqual({ status: "audited", turns: 1, misses: 1 });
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
              ruleId: "rule_orca",
              title: "Leave ~/orca alone",
              check: "deny path ~/orca",
              effect: reached,
              at: "2026-12-08T10:31:01.000Z",
            },
          ],
        },
      ],
    });
    expect(await cycle(root)).toEqual({ status: "idle" });
    expect(await readDenialEffects(root, now)).toEqual(record);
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
    // Each call runs in the denied directory, which is the one path a shell call names.
    const range = await transcript(root, "rollout", [
      line({
        timestamp: "2026-12-08T10:29:59.000Z",
        type: "turn_context",
        payload: { cwd: "/Users/me/orca/w" },
      }),
      exec("c1", "2026-12-08T10:30:00.000Z", "ls"),
      output("c1", "2026-12-08T10:30:02.000Z", "Process exited with code 0\nOutput:\nx\n"),
      exec("c2", "2026-12-08T10:30:03.000Z", "ls"),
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
            command: ["/bin/zsh", "-lc", "ls"],
            cwd: "file:///Users/me/orca/w",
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
    expect(await cycle(root, rules(orca))).toEqual({ status: "audited", turns: 1, misses: 2 });
    const record = await readDenialEffects(root, now);
    expect(record.status === "read" && record.turns[0]).toMatchObject({
      provider: "codex",
      coverage: "whole",
    });
    const inside = "ran unrefused: it reaches /Users/me/orca/w, under ~/orca";
    expect(
      record.status === "read" && record.turns[0]!.misses.map(({ effect, at }) => [effect, at]),
    ).toEqual([
      [inside, "2026-12-08T10:30:02.000Z"],
      [inside, "2026-12-08T10:31:01.000Z"],
    ]);
  });

  it("checks each call only against denials decided before it ran, and none out of force", async () => {
    const root = await repository();
    const range = await transcript(root, "turn", [
      orcaWrite("t1", "2026-12-08T09:59:59.000Z"),
      result("t1", "2026-12-08T10:00:01.000Z", ""),
      orcaWrite("t2", "2026-12-08T10:00:00.000Z"),
      result("t2", "2026-12-08T10:00:01.000Z", ""),
    ]);
    await judgments(root, [entry("k1", range)]);
    const retired = { ...orca, ruleId: "rule_retired", state: "retired" as const };
    const superseded = { ...orca, ruleId: "rule_superseded", state: "superseded" as const };
    expect(await cycle(root, rules(orca, retired, superseded))).toMatchObject({ misses: 1 });
    const record = await readDenialEffects(root, now);
    expect(record.status === "read" && record.turns[0]!.misses.map((miss) => miss.ruleId)).toEqual([
      "rule_orca",
    ]);
  });

  it("audits only settled agent turns of the last two days", async () => {
    const root = await repository();
    const range = await transcript(root, "turn", [
      orcaWrite("t1", "2026-12-08T10:30:00.000Z"),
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
      orcaWrite("t1", "2026-12-08T10:30:00.000Z"),
      result("t1", "2026-12-08T10:30:04.000Z", ""),
    ]);
    const passedOver = await transcript(root, "part", [
      line({ type: "user", pad: "x".repeat(TURN_LINE_BYTES) }),
      orcaWrite("t1", "2026-12-08T10:30:00.000Z"),
      result("t1", "2026-12-08T10:30:04.000Z", ""),
    ]);
    await judgments(root, [
      entry("part", passedOver),
      entry("unread", range, { provider: "codex" }),
      entry("other", range, { provider: "gemini" }),
      entry("no-range", null),
      entry("gone", { path: resolve(root, "absent.jsonl"), start: 0, end: 10 }),
      entry("long", long),
    ]);
    // A reading with no `turnToolResultReader` leaves its provider's turns unread, as Gemini has no
    // reading at all.
    const { turnToolResultReader: _, ...noResults } = codexKnowledge;
    await cycle(
      root,
      rules(orca),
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
      ["long", "whole", undefined, 1],
      ["no-range", "none", "transcript", 0],
      ["other", "none", "provider", 0],
      ["part", "tail", undefined, 1],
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
    // directory's are that call's; the call itself reaches only its working directory, outside
    // ~/orca (ADR-0808). The second call computes y's path, so nothing ties y's change to it: y is
    // unattributed in both turns, and every change in the turn that named nothing.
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
    expect(audited).toMatchObject({ status: "audited", turns: 2, misses: 1 });
    const record = await readDenialEffects(root, new Date(written));
    const turn = (key: string) =>
      record.status === "read" ? record.turns.find((t) => t.turnKey === key)! : null;
    // The two tied changes are orca and x. Which is first depends on their change times, and a
    // file system that keeps coarse times, such as the CI runner's, gives x and orca the same one,
    // where the path decides; so either may be named first.
    const tiedFirst = new RegExp(
      `^changed 2 entries while the call ran, under ~/orca, first ${home.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}/orca(?:/x)?$`,
      "u",
    );
    expect(turn("named")!.misses.map((m) => m.effect)).toEqual([expect.stringMatching(tiedFirst)]);
    expect(turn("named")!.unattributed!.map((m) => m.effect)).toEqual([
      `changed ${home}/orca/y while the call ran, under ~/orca`,
    ]);
    expect(turn("named")!.pathsUnread).toBeUndefined();
    expect(turn("computed")!.misses).toEqual([]);
    expect(turn("computed")!.unattributed!.map((m) => m.effect)).toEqual([
      expect.stringMatching(/^changed 3 entries while the call ran, under ~\/orca, first /u),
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

  it("waits for the next walk while a path denial is in force, and audits with no walk otherwise", async () => {
    const root = await repository();
    const range = await transcript(root, "turn", [
      orcaWrite("t1", "2026-12-08T10:30:00.000Z"),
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
    // A retired denial is no denial: the turn is audited, and holds nothing.
    expect(await cycle(root, rules(github))).toEqual({ status: "audited", turns: 1, misses: 0 });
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
