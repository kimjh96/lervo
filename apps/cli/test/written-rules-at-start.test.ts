// ADR-0908: a start that empties the context of a turn that wrote gives back the rules for its
// files at once, so the turn's next write, often its first call, no longer runs without them.
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { knowledgeStoreDirectoryOf } from "@lervo/project-storage";
import {
  REPOSITORY_RULE_PART_HANDLERS,
  REPOSITORY_RULE_SET_SCHEMA_VERSION,
  writtenFilesLine,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readTerminalKnowledgeSession } from "../src/terminal-knowledge-session.js";
import { observeTerminalKnowledgeDeliveries } from "../src/terminal-knowledge-observation.js";
import { repositoryRulePart } from "../src/terminal-rule-part-hook.js";
import { endTurnRuleChecksAtStop } from "../src/terminal-turn-rules-stop.js";
import {
  afterFixtureCommit,
  commitRule,
  deliveries,
  hook,
  pathRule,
  repository,
  required,
  sessionStart,
  storeEvents,
  tool,
} from "./knowledge-delivery-fixture.js";

const PROVIDER = "claude";
const SESSION = "session-1";
const held = (ruleId: string) => `Owner rule ${ruleId}:`;

/** The session's transcript, whose size names the start its parts' evidence belongs to. */
let transcriptPath = "";
let providerHome = "";
beforeEach(async () => {
  providerHome = await mkdtemp(resolve(tmpdir(), "lervo-written-rules-provider-"));
  await mkdir(join(providerHome, "projects"));
  transcriptPath = join(providerHome, "projects", `${SESSION}.jsonl`);
  await writeFile(transcriptPath, "");
  vi.stubEnv("CLAUDE_CONFIG_DIR", providerHome);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(providerHome, { recursive: true, force: true });
});

const compact = (root: string) =>
  sessionStart(root, "compact", { transcript_path: transcriptPath });

/** What each part handler of a start prints, in part order; "" for one that prints nothing. */
async function startParts(root: string): Promise<string[]> {
  const texts: string[] = [];
  for (let part = 1; part <= REPOSITORY_RULE_PART_HANDLERS; part += 1) {
    const answer = await hook(root, ["--rule-part", String(part)], {
      hook_event_name: "SessionStart",
      source: "compact",
      transcript_path: transcriptPath,
    });
    texts.push(answer.hookSpecificOutput?.additionalContext ?? "");
  }
  return texts;
}

/** A session whose turn holds the editing rule and wrote `apps/a.ts` with the edit tool. */
async function wrote(eventSchema?: Parameters<typeof repository>[0]): Promise<string> {
  const root = await repository(eventSchema);
  await sessionStart(root, "startup", { transcript_path: transcriptPath });
  const edit = { file_path: join(root, "apps/a.ts") };
  // The first try brings the rule and holds the call; the second runs.
  await tool(root, "Edit", edit);
  const ran = await tool(root, "Edit", edit, { tool_use_id: "toolu_again" });
  expect(ran.hookSpecificOutput?.permissionDecision).not.toBe("deny");
  await appendFile(transcriptPath, "{}\n");
  return root;
}

const prompt = (root: string) =>
  hook(root, [], {
    hook_event_name: "UserPromptSubmit",
    prompt: "Go on",
    transcript_path: transcriptPath,
  });

const session = (root: string) => readTerminalKnowledgeSession(root, PROVIDER, SESSION);

describe("the rules for written files at the start that emptied the context (ADR-0908)", () => {
  it.each(["before", "after"] as const)(
    "come whole after the rules for every action, with the parts run %s the start's own handler",
    async (order) => {
      const root = await wrote();
      if (order === "after") await compact(root);
      const texts = await startParts(root);
      if (order === "before") await compact(root);
      expect(texts[0]).toContain(held(required));
      expect(texts[0]).not.toContain(held(pathRule));
      expect(texts[1]).toContain(held(pathRule));
      expect(texts[1]).toContain("Split CLI modules by responsibility.");
      expect(texts[1]).toContain("These rules cover files an earlier command wrote (apps/a.ts).");
      expect(texts.join("")).not.toContain(held(commitRule));
      expect(texts.slice(2).join("")).toBe("");

      // The next write runs at once: its rule is held by the part's evidence and not sent again.
      const next = await tool(
        root,
        "Edit",
        { file_path: join(root, "apps/a.ts") },
        { tool_use_id: "toolu_next", transcript_path: transcriptPath },
      );
      expect(next.hookSpecificOutput?.permissionDecision).not.toBe("deny");
      expect(JSON.stringify(next)).not.toContain(held(pathRule));
      expect((await session(root)).delivered[pathRule]).toBeDefined();
      expect((await session(root)).writtenRulesDue).toBeUndefined();
      expect(await deliveries(root)).toContainEqual(
        expect.objectContaining({
          trigger: "session_start",
          loadedRuleIds: expect.arrayContaining([pathRule]),
        }),
      );
    },
  );

  it("come for a file only a look at the checkout finds", async () => {
    const root = await repository();
    await afterFixtureCommit();
    await sessionStart(root, "startup");
    await tool(root, "Bash", { command: "node scripts/generate.mjs" });
    expect((await session(root)).unprovenWrites).toBeDefined();
    await writeFile(resolve(root, "apps/a.ts"), "export const a = 1;\n");
    await compact(root);
    expect((await startParts(root))[1]).toContain(held(pathRule));
    // The call that looks keeps it as this turn's.
    await tool(root, "Read", { file_path: join(root, "README.md") });
    expect((await session(root)).writtenPaths).toContain("apps/a.ts");
  });

  it("say that a look for other files failed, beside a file the session knows it wrote", async () => {
    const root = await wrote();
    await afterFixtureCommit();
    await tool(root, "Bash", { command: "node scripts/generate.mjs" });
    expect((await session(root)).unprovenWrites).toBeDefined();
    await compact(root);
    const seen = (await startParts(root))[1];
    expect(seen).toContain(writtenFilesLine({ paths: ["apps/a.ts"] }));
    // Git cannot list what changed over an index it cannot read.
    await writeFile(join(root, ".git/index"), "not an index");
    const unseen = (await startParts(root))[1];
    expect(unseen).toContain(held(pathRule));
    expect(unseen).toContain(writtenFilesLine({ paths: ["apps/a.ts"], unseen: true }));
  });

  it("do not come when the turn wrote nothing, or nothing a rule covers", async () => {
    const root = await repository();
    await sessionStart(root, "startup");
    await tool(root, "Read", { file_path: join(root, "apps/a.ts") });
    await compact(root);
    expect((await startParts(root)).slice(1).join("")).toBe("");

    await tool(root, "Write", { file_path: join(root, "notes.txt"), content: "x" });
    expect((await session(root)).writtenPaths).toEqual(["notes.txt"]);
    await compact(root);
    expect((await startParts(root)).join("")).not.toContain("These rules cover files");
  });

  const earlier = "These rules cover files an earlier turn of this session wrote (apps/a.ts).";

  it.each([
    ["before the next prompt", ["compact", "prompt"]],
    ["before the next turn's first write", ["prompt", "compact"]],
    ["after a turn that wrote nothing", ["prompt", "look", "prompt", "compact"]],
  ] as const)(
    "come for the files the last turn that wrote did, emptied %s (ADR-1054)",
    async (_when, steps) => {
      const root = await wrote();
      const printed: string[] = [];
      for (const step of steps) {
        if (step === "prompt") await prompt(root);
        else if (step === "look") await tool(root, "Bash", { command: "node scripts/check.mjs" });
        else {
          await compact(root);
          printed.push(...(await startParts(root)));
        }
      }
      expect(printed[1]).toContain(held(pathRule));
      // Only a start beside the turn that wrote asks for its files to be checked again.
      expect(printed[1]!.includes(earlier)).toBe(steps[0] === "prompt");
      const next = await tool(
        root,
        "Edit",
        { file_path: join(root, "apps/a.ts") },
        { tool_use_id: "toolu_next", transcript_path: transcriptPath },
      );
      expect(next.hookSpecificOutput?.permissionDecision).not.toBe("deny");
      expect(JSON.stringify(next)).not.toContain(held(pathRule));
    },
  );

  it("stay due past a prompt, and never count the earlier turn's files as this turn's (ADR-1054)", async () => {
    const root = await wrote(23);
    await compact(root);
    await prompt(root);
    expect(await session(root)).toMatchObject({
      writtenRulesDue: true,
      lastWrittenPaths: ["apps/a.ts"],
    });
    const read = await tool(root, "Read", { file_path: join(root, "README.md") });
    expect(read.hookSpecificOutput?.additionalContext).toContain(earlier);
    expect(read.hookSpecificOutput?.additionalContext).toContain(held(pathRule));
    const given = await session(root);
    expect(given.writtenRulesDue).toBeUndefined();
    expect(given.writtenPaths).toBeUndefined();
    // This turn's own shell write of the same file is this turn's.
    await afterFixtureCommit();
    await tool(root, "Bash", { command: "node scripts/generate.mjs" });
    for (const file of ["apps/a.ts", "apps/b.ts"])
      await writeFile(resolve(root, file), "export const a = 2;\n");
    await endTurnRuleChecksAtStop({
      workingDirectory: root,
      provider: PROVIDER,
      providerSessionId: SESSION,
      now: new Date(),
    });
    await observeTerminalKnowledgeDeliveries(root, new Date());
    const checks = await storeEvents(root, "knowledge.turn.rules_checked");
    expect(checks.at(-1)).toMatchObject({ endedBy: "stop", writtenPaths: 2, uncheckedWrites: 0 });
    // The next turn remembers the files only the Stop saw.
    await prompt(root);
    expect((await session(root)).lastWrittenPaths?.toSorted()).toEqual(["apps/a.ts", "apps/b.ts"]);
  });

  it.each([
    ["the same turn goes on", []],
    ["the next prompt comes", ["prompt"]],
    ["the context empties again", ["compact"]],
  ] as const)(
    "all come though the new turn writes elsewhere before they are given and then %s (ADR-1054)",
    async (_when, steps) => {
      const root = await repository();
      const long = ["4", "5", "6"].map((digit) => `rule_${digit.repeat(24)}`);
      for (const ruleId of long)
        await writeFile(
          resolve(root, `docs/instructions/generated/${ruleId}.md`),
          `---\nlervo:\n  durableInstruction:\n    ruleId: ${ruleId}\n    scope:\n      paths: [apps/**]\n---\n\n# Long\n\n${"Keep parts apart. ".repeat(390)}\n`,
        );
      await afterFixtureCommit();
      await sessionStart(root, "startup", { transcript_path: transcriptPath });
      const covering = [pathRule, ...long];
      const edit = { file_path: join(root, "apps/a.ts") };
      for (let call = 0; (await session(root)).writtenPaths === undefined; call += 1) {
        expect(call).toBeLessThan(covering.length + 1);
        await tool(root, "Edit", edit, { tool_use_id: `toolu_edit_${call}` });
      }
      await prompt(root);
      await compact(root);

      let got = "";
      const call = async (name: string, file: string, id: string) => {
        const answer = await tool(
          root,
          name,
          { file_path: join(root, file) },
          { tool_use_id: id, transcript_path: transcriptPath },
        );
        got += answer.hookSpecificOutput?.additionalContext ?? "";
      };
      // No rule covers this file, and no answer has room for them all.
      await call("Write", "notes.txt", "toolu_notes");
      expect((await session(root)).writtenPaths).toEqual(["notes.txt"]);
      expect(covering.filter((ruleId) => !got.includes(held(ruleId)))).not.toEqual([]);
      for (const step of steps) {
        if (step === "prompt") await prompt(root);
        else {
          await compact(root);
          got = "";
        }
      }
      for (let index = 0; index < covering.length; index += 1)
        await call("Read", "README.md", `toolu_read_${index}`);
      expect(covering.filter((ruleId) => !got.includes(held(ruleId)))).toEqual([]);
      expect((await session(root)).writtenRulesDue).toBeUndefined();
    },
  );

  it("say so when they cannot be read, and stay due with the next call", async () => {
    const root = await wrote();
    await compact(root);
    const directory = await knowledgeStoreDirectoryOf(root);
    await startParts(root); // Builds the set beside the store, which outlives the broken store.
    for (const file of ["events.sqlite-wal", "events.sqlite-shm"])
      await rm(join(directory, file), { force: true });
    await writeFile(join(directory, "events.sqlite"), "not a store");
    const texts = await startParts(root);
    expect(texts[0]).toContain("written_rules_failed");
    expect(texts.join("")).not.toContain(held(pathRule));
    expect((await session(root)).writtenRulesDue).toBe(true);
  });
});

describe("the parts of the rules for written files", () => {
  const LIMIT = 9_000;
  const rules = (count: number, length: number, digit: string) =>
    Array.from({ length: count }, (_, index) => ({
      ruleId: `rule_${digit}${String(index).padStart(23, "0")}`,
      contentHash: `sha256:${digit}${index}`,
      block: "x".repeat(length),
    }));
  const loaded = (count: number) => ({
    set: {
      schemaVersion: REPOSITORY_RULE_SET_SCHEMA_VERSION,
      authority: "store" as const,
      emptyHost: false,
      version: 9,
      seq: 1,
      ruleSetDigest: "sha256:rules",
      deliverySetDigest: "sha256:delivery",
      builtAt: "2026-12-04T00:00:00.000Z",
      unreadable: [],
      rules: rules(count, 1_500, "a"),
    },
    miss: null,
  });
  const written = (count: number, length = 1_500) => ({
    cover: "These rules cover files.",
    rules: rules(count, length, "b"),
  });
  const parts = (every: number, due: ReturnType<typeof written>[] | "failed") =>
    Array.from({ length: REPOSITORY_RULE_PART_HANDLERS }, (_, index) =>
      repositoryRulePart(loaded(every), index + 1, LIMIT, due),
    );
  const printed = (answers: ReturnType<typeof parts>) =>
    answers.flatMap((answer) => answer.rules.filter((rule) => !rule.named));

  it("keep whole rules within the answer limit and count only what a part printed", () => {
    const answers = parts(6, [written(40)]);
    for (const answer of answers) expect(answer.text!.length).toBeLessThanOrEqual(LIMIT);
    // Two parts for six rules for every action, then five written rules in each part left.
    expect(printed(answers).filter((rule) => rule.ruleId.startsWith("rule_a"))).toHaveLength(6);
    expect(printed(answers).filter((rule) => rule.ruleId.startsWith("rule_b"))).toHaveLength(
      5 * (REPOSITORY_RULE_PART_HANDLERS - 2),
    );
  });

  it("leave a rule too long for a part to the next call, neither printed nor named", () => {
    const answers = parts(0, [written(1, LIMIT)]);
    expect(answers.flatMap((answer) => answer.rules)).toEqual([]);
  });

  it("number the parts for every action among themselves", () => {
    expect(parts(1, [written(1)])[0]!.text).toContain("(part 1 of 1)");
  });

  it("lead each group by what it covers, and share a part between groups (ADR-1078)", () => {
    const acts = { cover: "These rules cover acts.", rules: rules(5, 1_500, "c") };
    const [, shared, rest, none] = parts(1, [written(3), acts]);
    // Five such rules fill a part: three for files and two for acts, then the other three.
    expect(shared!.text!.split("These rules cover")).toHaveLength(3);
    expect(shared!.rules.map(({ ruleId }) => ruleId[5])).toEqual(["b", "b", "b", "c", "c"]);
    expect(rest!.text!.split("These rules cover")).toHaveLength(2);
    expect(rest!.text).toContain(acts.cover);
    expect(rest!.rules.map(({ ruleId }) => ruleId[5])).toEqual(["c", "c", "c"]);
    expect(none!.text).toBeNull();
  });

  it("name a failed read in part 1 only", () => {
    const answers = parts(1, "failed");
    expect(answers[0]!.text).toContain("written_rules_failed");
    expect(answers.slice(1).every((answer) => answer.text === null)).toBe(true);
  });
});
