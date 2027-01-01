import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  commitRule,
  deliveries,
  repository,
  ruleText,
  sessionStart,
  tool,
} from "./knowledge-delivery-fixture.js";

const RULES = 12;
const BODY = 1_000;
const ruleId = (index: number) => `rule_${String(index).padStart(2, "0").repeat(12)}`;
const body = (index: number) => String.fromCharCode(65 + index).repeat(BODY);

/** A repository whose rules for `apps/` pass what one answer takes whole. */
async function manyPathRules(): Promise<string> {
  const root = await repository();
  for (let index = 0; index < RULES; index += 1)
    await writeFile(
      resolve(root, `docs/instructions/generated/${ruleId(index)}.md`),
      ruleText(ruleId(index), `Rule ${index}`, "    scope:\n      paths: [apps/**]\n", body(index)),
    );
  return root;
}

const context = async (answer: ReturnType<typeof tool>) =>
  (await answer).hookSpecificOutput?.additionalContext ?? "";
const read = (root: string, extra = {}) =>
  tool(root, "Read", { file_path: resolve(root, "apps/a.ts") }, extra);
/** A call that selects none of the rules for `apps/`. */
const other = (root: string, extra = {}) => tool(root, "Bash", { command: "ls docs" }, extra);
const brought = (text: string) =>
  Array.from({ length: RULES }, (_, index) => index).filter((index) => text.includes(body(index)));

describe("rules a read had no room for (ADR-1196)", () => {
  it("fills the read's answer, then brings the rest with calls their scope does not match", async () => {
    const root = await manyPathRules();
    await sessionStart(root, "startup");
    const first = await context(read(root));
    expect(first).toContain("each comes in full later in this answer or with a later tool call");
    expect(brought(first).length).toBeGreaterThan(2);
    expect(brought(first).length).toBeLessThan(RULES);
    expect(first.length).toBeLessThanOrEqual(10_000);

    const second = await context(other(root));
    expect(second).toMatch(/^Lervo knowledge v0 /u);
    expect([...brought(first), ...brought(second)].sort((a, b) => a - b)).toEqual(
      Array.from({ length: RULES }, (_, index) => index),
    );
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

  it("holds no call for them, and a held call's reason carries none", async () => {
    const root = await manyPathRules();
    await sessionStart(root, "startup");
    const seen = brought(await context(read(root)));
    const held = await tool(root, "Bash", { command: "git commit -m 'feat: x'" });
    expect(held.hookSpecificOutput?.permissionDecision).toBe("deny");
    const reason = held.hookSpecificOutput!.permissionDecisionReason!;
    expect(reason).toContain(commitRule);
    expect(brought(reason)).toEqual([]);
    const repeated = await tool(root, "Bash", { command: "git commit -m 'feat: x'" });
    expect(repeated.hookSpecificOutput?.permissionDecision).toBeUndefined();
    const rest = brought(repeated.hookSpecificOutput?.additionalContext ?? "");
    expect(seen.length + rest.length).toBe(RULES);
  });
});
