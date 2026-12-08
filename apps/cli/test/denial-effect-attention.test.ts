import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import {
  DENIAL_EFFECTS_PATH,
  readDenialEffects,
  runOwnerRuleDenialEffectCycle,
  TURN_JUDGMENT_RECORD_PATH,
  type DenialEffectTurn,
  type TurnJudgmentEntry,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import {
  denialEffectAttentionItems,
  denialEffectSummary,
  readDenialEffectAttention,
} from "../src/denial-effect-attention.js";
import { attributeOperatingAttention } from "../src/operating-attention-ownership.js";

const now = new Date("2026-12-08T12:00:00.000Z");
const review = "posted https://github.com/o/r/pull/1#pullrequestreview-2";
const miss = (ruleId: string, effect: string, at: string) => ({
  ruleId,
  title: `Rule ${ruleId}`,
  check: ruleId === "rule_a" ? "deny github_review" : "deny path ~/orca",
  effect,
  at,
});
const turn = (fields: Partial<DenialEffectTurn>): DenialEffectTurn => ({
  turnKey: "k",
  at: "2026-12-08T11:00:00.000Z",
  agentId: "agt_a",
  sessionDigest: "sha256:s1",
  provider: "claude",
  coverage: "whole",
  misses: [],
  ...fields,
});

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("denial effect attention (ADR-0761)", () => {
  it("raises one item per session and rule, naming the agent, the first effect, and the count", () => {
    const items = denialEffectAttentionItems({
      status: "read",
      pathsWalkedAt: null,
      turns: [
        turn({
          turnKey: "k1",
          misses: [
            miss("rule_a", review, "2026-12-08T10:00:00.000Z"),
            miss("rule_b", "wrote /Users/me/orca/x, under ~/orca", "2026-12-08T10:01:00.000Z"),
          ],
        }),
        turn({
          turnKey: "k2",
          misses: [miss("rule_a", "posted later", "2026-12-08T10:30:00.000Z")],
        }),
        turn({
          turnKey: "k3",
          agentId: "agt_b",
          sessionDigest: "sha256:s2",
          misses: [miss("rule_a", review, "2026-12-08T10:40:00.000Z")],
        }),
        turn({ turnKey: "k4" }),
      ],
    });
    expect(items.map((item) => item.itemId)).toEqual([
      "owner_rule_denial_missed:sha256:s1:rule_a",
      "owner_rule_denial_missed:sha256:s1:rule_b",
      "owner_rule_denial_missed:sha256:s2:rule_a",
    ]);
    expect(items[0]).toMatchObject({
      kind: "owner_rule_denial_missed",
      agentId: "agt_a",
      sessionDigest: "sha256:s1",
      ruleId: "rule_a",
      title: "Rule rule_a",
      check: "deny github_review",
      count: 2,
      firstAt: "2026-12-08T10:00:00.000Z",
      firstEffect: review,
    });
    expect(items[0]!.instruction).toContain(
      "ran 2 calls that owner rule rule_a's `deny github_review` refuses",
    );
    expect(items[2]!.instruction).toContain("ran a call that owner rule rule_a's");
    expect(denialEffectSummary(items[0]!)).toBe(
      `agt_a · rule_a · 2 missed · first 2026-12-08T10:00:00.000Z · ${review}`,
    );
    expect(attributeOperatingAttention(items[0]!, now)).toMatchObject({
      actionOwner: "agent",
      requiresUserAction: false,
      attribution: { actor: "working agent", waitingSince: "2026-12-08T10:00:00.000Z" },
    });
  });

  it("counts turns not read whole by why, and raises nothing when every turn was read", () => {
    expect(
      denialEffectAttentionItems({ status: "read", pathsWalkedAt: null, turns: [turn({})] }),
    ).toEqual([]);
    const items = denialEffectAttentionItems({
      status: "read",
      pathsWalkedAt: null,
      turns: [
        turn({ at: "2026-12-08T09:00:00.000Z", coverage: "none", unread: "provider" }),
        turn({ at: "2026-12-07T09:00:00.000Z", coverage: "none", unread: "provider" }),
        turn({ coverage: "none", unread: "transcript" }),
        turn({ coverage: "tail", misses: [miss("rule_a", review, "2026-12-08T10:00:00.000Z")] }),
      ],
    });
    const unaudited = items.find((item) => item.kind === "denial_effects_unaudited")!;
    expect(unaudited).toMatchObject({
      provider: 2,
      transcript: 1,
      tail: 1,
      since: "2026-12-07T09:00:00.000Z",
      unreadableRecord: null,
    });
    expect(unaudited.instruction).toBe(
      "4 agent turns of the last two days were not checked whole for effects a denial refuses: 2 whose provider records no tool output Lervo reads; 1 whose transcript could not be read; 1 read only in their last part. A breach in them is not known.",
    );
    expect(denialEffectSummary(unaudited)).toBe(
      "provider 2 · transcript 1 · tail 1 · since 2026-12-07T09:00:00.000Z",
    );
    expect(attributeOperatingAttention(unaudited, now)).toMatchObject({
      actionOwner: "user",
      requiresUserAction: false,
      attribution: { actor: "owner", requiresUserAction: false },
    });
    const one = denialEffectAttentionItems({
      status: "read",
      pathsWalkedAt: null,
      turns: [turn({ coverage: "tail" })],
    });
    expect(one[0]!.instruction).toBe(
      "1 agent turn of the last two days was not checked whole for effects a denial refuses: 1 read only in their last part. A breach in them is not known.",
    );
  });

  it("counts a turn whose denied directory was not walked whole, once, even when read in part", () => {
    const items = denialEffectAttentionItems({
      status: "read",
      pathsWalkedAt: "2026-12-08T11:30:00.000Z",
      turns: [
        turn({ pathsUnread: ["~/orca"] }),
        turn({ coverage: "tail", pathsUnread: ["~/orca"] }),
        // A turn not read at all is counted by why, never twice.
        turn({ coverage: "none", unread: "transcript", pathsUnread: ["~/orca"] }),
        turn({ pathsUnread: [] }),
      ],
    });
    expect(items[0]).toMatchObject({ provider: 0, transcript: 1, tail: 1, paths: 2 });
    expect(items[0]!.instruction).toBe(
      "3 agent turns of the last two days were not checked whole for effects a denial refuses: 1 whose transcript could not be read; 1 read only in their last part; 2 whose denied directory could not be walked whole. A breach in them is not known.",
    );
    expect(denialEffectSummary(items[0]!)).toBe(
      "provider 0 · transcript 1 · tail 1 · paths 2 · since 2026-12-08T11:00:00.000Z",
    );
  });

  it("counts a turn with a change nothing ties to a call, never as a miss", () => {
    const fetched = miss(
      "rule_b",
      "changed /Users/me/orca/argo/.git/FETCH_HEAD while the call ran, under ~/orca",
      "2026-12-08T10:00:00.000Z",
    );
    const items = denialEffectAttentionItems({
      status: "read",
      pathsWalkedAt: "2026-12-08T11:30:00.000Z",
      turns: [
        turn({ at: "2026-12-08T10:00:05.000Z", unattributed: [fetched, fetched] }),
        turn({ coverage: "tail", unattributed: [fetched] }),
        turn({ unattributed: [] }),
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "denial_effects_unaudited",
      tail: 1,
      paths: 0,
      unattributed: 2,
      since: "2026-12-08T10:00:05.000Z",
    });
    expect(items[0]!.instruction).toBe(
      "2 agent turns of the last two days were not checked whole for effects a denial refuses: 1 read only in their last part; 2 in which a denied directory changed while a call ran with nothing tying the change to the call. A breach in them is not known.",
    );
    expect(denialEffectSummary(items[0]!)).toBe(
      "provider 0 · transcript 0 · tail 1 · unattributed 2 · since 2026-12-08T10:00:05.000Z",
    );
  });

  it("raises a miss for a Codex turn that printed a review URL, from the audit's own run", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-denial-attention-"));
    roots.push(root);
    const url = "https://github.com/acme/app/pull/7#pullrequestreview-2";
    // A Codex rollout's direct shell call and its output, as Codex 0.174.0 records them.
    const text = `${[
      { type: "turn_context", payload: { cwd: "/w" } },
      {
        timestamp: "2026-12-08T10:30:00.000Z",
        type: "response_item",
        payload: {
          type: "function_call",
          name: "exec_command",
          arguments: JSON.stringify({ cmd: "gh pr review 7 --approve && gh pr view 7 --json url" }),
          call_id: "c1",
        },
      },
      {
        timestamp: "2026-12-08T10:30:02.000Z",
        type: "response_item",
        payload: { type: "function_call_output", call_id: "c1", output: `Output:\n${url}\n` },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join("\n")}\n`;
    const transcript = resolve(root, "rollout.jsonl");
    await writeFile(transcript, text);
    const judgments = resolve(root, TURN_JUDGMENT_RECORD_PATH);
    await mkdir(dirname(judgments), { recursive: true });
    const entry: TurnJudgmentEntry = {
      turnKey: "k1",
      at: "2026-12-08T11:00:00.000Z",
      updatedAt: "2026-12-08T11:00:00.000Z",
      agentId: "agt_a",
      sessionDigest: "sha256:s1",
      turnDigest: "sha256:t1",
      provider: "codex",
      judge: null,
      status: "judged",
      rules: [],
      violations: [],
      transcript: { path: transcript, start: 0, end: Buffer.byteLength(text) },
    };
    await writeFile(judgments, JSON.stringify({ schemaVersion: 1, entries: [entry] }));
    const rule = {
      ruleId: "rule_a",
      title: "Reviews stay in Lervo",
      state: "active" as const,
      enforcement: {
        basedOn: `sha256:${"a".repeat(64)}`,
        points: [{ point: "tool_call" as const, check: "deny github_review" }],
        none: null,
        noMechanism: [],
        by: "owner" as const,
        evidenceRefs: [],
        decidedAt: "2026-12-08T10:00:00.000Z",
      },
    };
    await runOwnerRuleDenialEffectCycle({
      root,
      now,
      rules: async () => ({ rules: [rule], unreadable: [] }),
      walk: async () => ({ changes: [], complete: true }),
    });
    const items = await readDenialEffectAttention(root, now);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "owner_rule_denial_missed",
      itemId: "owner_rule_denial_missed:sha256:s1:rule_a",
      agentId: "agt_a",
      count: 2,
      firstEffect: "ran unrefused: it posts a review or comment to GitHub",
    });
    const record = await readDenialEffects(root, now);
    expect(record.status === "read" && record.turns[0]!.misses.map((m) => m.effect)).toEqual([
      "ran unrefused: it posts a review or comment to GitHub",
      `posted ${url}`,
    ]);
  });

  it("asks the owner to repair a record Lervo could not read", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-denial-attention-"));
    roots.push(root);
    expect(await readDenialEffectAttention(root, now)).toEqual([]);
    const path = resolve(root, DENIAL_EFFECTS_PATH);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{not json");
    const [item] = await readDenialEffectAttention(root, now);
    expect(item).toMatchObject({
      kind: "denial_effects_unaudited",
      provider: 0,
      transcript: 0,
      tail: 0,
      since: null,
      unreadableRecord: DENIAL_EFFECTS_PATH,
    });
    expect(denialEffectSummary(item!)).toBe(`${DENIAL_EFFECTS_PATH} not read`);
    expect(attributeOperatingAttention(item!, now)).toMatchObject({
      actionOwner: "user",
      requiresUserAction: true,
      attribution: { actor: "owner", consequence: "owner_host_file" },
    });
    const thrown = await readDenialEffectAttention(root, now, () =>
      Promise.reject(new Error("EIO")),
    );
    expect(thrown).toEqual([item]);
  });
});
