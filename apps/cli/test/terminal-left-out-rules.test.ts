import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  commitRule,
  deliveries,
  repository,
  ruleText,
  sessionStart,
  tool,
} from "./knowledge-delivery-fixture.js";

/** What a push or a commit is told of its decisions, the longest seen in a real answer. */
const LONGEST_DECISION_LINES = "-".repeat(3_129);
vi.mock("../src/decision-comparison-checkout.js", async (original) => ({
  ...(await original<object>()),
  decisionContextBeforeAction: ({ calls }: { calls: readonly { kind: string }[] }) =>
    Promise.resolve(calls.some(({ kind }) => kind === "action") ? LONGEST_DECISION_LINES : null),
}));

/** What Claude takes of one answer whole, and the room kept in it for lines told after the rules. */
const WHOLE_ANSWER = 10_000;
const OTHER_LINES = 1_000;
const RULES = 12;
const BODY = 1_000;
const ruleId = (index: number) => `rule_${String(index).padStart(2, "0").repeat(12)}`;
const body = (index: number, length = BODY) => String.fromCharCode(65 + index).repeat(length);

/** A repository with a rule for `apps/` of each length. */
async function pathRules(lengths: readonly number[]): Promise<string> {
  const root = await repository();
  for (const [index, length] of lengths.entries())
    await writeFile(
      resolve(root, `docs/instructions/generated/${ruleId(index)}.md`),
      ruleText(
        ruleId(index),
        `Rule ${index}`,
        "    scope:\n      paths: [apps/**]\n",
        body(index, length),
      ),
    );
  return root;
}
/** One whose rules for `apps/` pass what one answer takes whole. */
const manyPathRules = () => pathRules(Array.from({ length: RULES }, () => BODY));

const context = async (answer: ReturnType<typeof tool>) =>
  (await answer).hookSpecificOutput?.additionalContext ?? "";
const read = (root: string, extra = {}) =>
  tool(root, "Read", { file_path: resolve(root, "apps/a.ts") }, extra);
const bash = (root: string, command: string, extra = {}) => tool(root, "Bash", { command }, extra);
/** A call that selects none of the rules for `apps/`. */
const other = (root: string, extra = {}) => bash(root, "ls docs", extra);
const every = Array.from({ length: RULES }, (_, index) => index);
const brought = (text: string) => every.filter((index) => text.includes(body(index)));

describe("rules a read had no room for (ADR-1196)", () => {
  it("fills the read's answer, then brings the rest with calls their scope does not match", async () => {
    const root = await manyPathRules();
    await sessionStart(root, "startup");
    const first = await context(read(root));
    expect(first).toContain("each comes in full later in this answer or with a later tool call");
    expect(brought(first).length).toBeGreaterThan(2);
    expect(brought(first).length).toBeLessThan(RULES);
    expect(first.length).toBeLessThanOrEqual(WHOLE_ANSWER - OTHER_LINES);

    const second = await context(other(root));
    expect(second).toMatch(/^Lervo knowledge v0 /u);
    expect([...brought(first), ...brought(second)].sort((a, b) => a - b)).toEqual(every);
    // The session holds them now: neither another call nor one their scope matches brings one again.
    expect(brought(await context(other(root)))).toEqual([]);
    expect(brought(await context(read(root)))).toEqual([]);

    const recorded = await deliveries(root);
    const loaded = recorded.flatMap((delivery) => delivery.loadedRuleIds as string[]);
    for (let index = 0; index < RULES; index += 1)
      expect(loaded.filter((id) => id === ruleId(index))).toHaveLength(1);
  });

  it("forgets them when the context is emptied, and gives a subagent none of the session's", async () => {
    const root = await manyPathRules();
    await sessionStart(root, "startup");
    await read(root);
    expect(brought(await context(other(root, { agent_id: "sub-1" })))).toEqual([]);
    await sessionStart(root, "compact");
    expect(brought(await context(other(root)))).toEqual([]);
  });

  it("comes with the reason of a held call, before the call can run", async () => {
    const root = await manyPathRules();
    await sessionStart(root, "startup");
    const seen = brought(await context(read(root)));
    const held = await bash(root, "git commit -m 'feat: x'");
    expect(held.hookSpecificOutput?.permissionDecision).toBe("deny");
    const reason = held.hookSpecificOutput!.permissionDecisionReason!;
    expect(reason).toContain(commitRule);
    expect(reason.length).toBeLessThanOrEqual(WHOLE_ANSWER);
    expect([...seen, ...brought(reason)].sort((a, b) => a - b)).toEqual(every);
    const last = (await deliveries(root)).at(-1)!;
    expect([last.decision, (last.loadedRuleIds as string[]).length]).toEqual([
      "deny",
      RULES - seen.length,
    ]);

    const repeated = await bash(root, "git commit -m 'feat: x'");
    expect(repeated.hookSpecificOutput?.permissionDecision).toBeUndefined();
    expect(brought(repeated.hookSpecificOutput?.additionalContext ?? "")).toEqual([]);
  });

  it("brings a rule that the read of a held call could only name", async () => {
    const root = await pathRules([2_500, 1_200, 1_200]);
    await sessionStart(root, "startup");
    const held = await bash(root, "cat apps/a.ts && git commit -m 'feat: x'");
    expect(held.hookSpecificOutput?.permissionDecision).toBe("deny");
    expect(brought(held.hookSpecificOutput!.permissionDecisionReason!)).toEqual([0, 1, 2]);
  });

  it("keeps the room free that other lines may take", async () => {
    // All of them would fit in what Claude takes whole, but not beside that room.
    const lengths = Array.from({ length: 8 }, (_, index) => (index < 6 ? BODY : 450));
    const root = await pathRules(lengths);
    const missing = (text: string) =>
      lengths.flatMap((length, index) => (text.includes(body(index, length)) ? [] : [index]));
    await sessionStart(root, "startup");
    const left = missing(await context(read(root)));
    expect(left).toHaveLength(1);
    expect(missing(await context(other(root)))).not.toContain(left[0]);
  });

  it("leaves an act's answer to what the act is told, and waits for the next call", async () => {
    const root = await manyPathRules();
    await sessionStart(root, "startup");
    const seen = brought(await context(read(root)));
    const pushed = await bash(root, "git push origin x");
    expect(pushed.hookSpecificOutput?.permissionDecision).toBeUndefined();
    const told = pushed.hookSpecificOutput!.additionalContext!;
    expect(told).toContain(LONGEST_DECISION_LINES);
    expect(told.length).toBeLessThanOrEqual(WHOLE_ANSWER);
    expect(brought(told)).toEqual([]);
    expect([...seen, ...brought(await context(other(root)))].sort((a, b) => a - b)).toEqual(every);
  });
});
