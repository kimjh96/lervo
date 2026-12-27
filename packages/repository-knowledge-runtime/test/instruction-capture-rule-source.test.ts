import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  readRuleSource,
  recordRuleSource,
  RULE_SOURCE_ROOT,
  ruleSourcesFrom,
  rulesSaidLater,
} from "../src/instruction-capture-rule-source.js";
import { ruleSourceCheck, type RuleCheckOccasion } from "../src/instruction-capture-rule-check.js";

const agreed = (occasion: RuleCheckOccasion) =>
  ruleSourceCheck(
    occasion,
    { verdict: "agree", reasonIds: [] },
    new Date("2026-12-01T00:00:00.000Z"),
  );

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ruleId = `rule_${"a".repeat(24)}`;

describe("who said each sentence of a rule", () => {
  // Only words sent in the app are the owner's (ADR-0700). A request a person confirmed at a
  // terminal may be an agent's text they pasted, so it is named apart.
  it("names a request confirmed at a terminal apart from the owner's words", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-source-"));
    roots.push(root);
    await recordRuleSource(root, {
      ruleId,
      statement: "Never push on Fridays. Tell the team first.",
      exceptions: [],
      turns: [
        {
          turn: "Never push on Fridays.",
          precedingAgentTurn: null,
          messageId: null,
          saidAt: "2026-12-02T10:00:00.000Z",
          via: "terminal",
        },
      ],
      quotes: [],
      check: agreed("registered"),
      now: new Date("2026-12-02T10:00:00.000Z"),
    });
    expect(await readRuleSource(root, ruleId)).toMatchObject({
      messages: [{ messageId: null, via: "terminal" }],
      sentences: [
        { text: "Never push on Fridays", label: "confirmed_at_terminal", message: 0 },
        { text: "Tell the team first", label: "checked_wording", message: null },
      ],
    });
  });

  it("keeps the owner's words of a source it does not know when the rule is stated again", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-source-"));
    roots.push(root);
    const newer = JSON.stringify({ schemaVersion: 2, ruleId, ownerWords: ["Never on Fridays."] });
    await mkdir(resolve(root, RULE_SOURCE_ROOT), { recursive: true });
    await writeFile(resolve(root, RULE_SOURCE_ROOT, `${ruleId}.json`), newer, { mode: 0o600 });
    await recordRuleSource(root, {
      ruleId,
      statement: "Never push on Fridays.",
      exceptions: [],
      turns: [
        {
          turn: "Never push on Fridays.",
          precedingAgentTurn: null,
          messageId: null,
          saidAt: "2026-12-02T10:00:00.000Z",
          via: "app",
        },
      ],
      quotes: [],
      check: agreed("registered"),
      now: new Date("2026-12-02T10:00:00.000Z"),
    });
    expect(await readRuleSource(root, ruleId)).toMatchObject({ schemaVersion: 1, ruleId });
    const aside = resolve(root, ".lervo/state/knowledge/set-aside");
    const names = await readdir(aside);
    expect(names).toHaveLength(1);
    expect(await readFile(resolve(aside, names[0]!), "utf8")).toBe(newer);
  });

  // An unread source could hold the rule these words already gave, so the check must not pass.
  it("fails the search for rules of a message when one source does not read", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-source-"));
    roots.push(root);
    await mkdir(resolve(root, RULE_SOURCE_ROOT), { recursive: true });
    const path = resolve(root, RULE_SOURCE_ROOT, `${ruleId}.json`);
    await writeFile(path, "{}");
    await chmod(path, 0);
    await expect(ruleSourcesFrom(root, [])).rejects.toMatchObject({ code: "EACCES" });
  });

  it("names the rules whose owner's words were said after a time, and none it cannot compare", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-source-"));
    roots.push(root);
    const newer = `rule_${"b".repeat(24)}`;
    await recordRuleSource(root, {
      ruleId: newer,
      statement: "Push on Fridays.",
      exceptions: [],
      turns: [
        {
          turn: "Push on Fridays.",
          precedingAgentTurn: null,
          messageId: `msg_${"b".repeat(24)}`,
          saidAt: "2026-12-02T12:00:00.000Z",
          via: "app",
        },
      ],
      quotes: [],
      check: agreed("registered"),
      now: new Date("2026-12-02T12:00:00.000Z"),
    });
    const unsourced = `rule_${"c".repeat(24)}`;
    const paths = [`docs/instructions/generated/${newer}.md`, unsourced];
    expect(await rulesSaidLater(root, paths, "2026-12-02T11:00:00.000Z")).toEqual([newer]);
    expect(await rulesSaidLater(root, paths, "2026-12-02T13:00:00.000Z")).toEqual([]);
  });
});
