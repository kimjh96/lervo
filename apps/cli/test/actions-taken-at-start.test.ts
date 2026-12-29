// ADR-1078: a context emptied by a compaction gets back the rules for the kinds of action its
// session took, before the next one, so that action is not held for rules the session followed
// already. A rule that did not come back still holds the act: it always arrives before the act runs.
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { REPOSITORY_RULE_PART_HANDLERS, terminalHookCommand } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readTerminalKnowledgeSession } from "../src/terminal-knowledge-session.js";
import { parseKnowledgeSession } from "../src/terminal-stored-knowledge-session.js";
import {
  commitRule,
  hook,
  pathRule,
  repository,
  required,
  sessionStart,
  tool,
} from "./knowledge-delivery-fixture.js";

const PROVIDER = "claude";
const SESSION = "session-1";
const COVER = "acts this session has taken or tried (commit)";
const COMMIT = { command: "git commit -m x" };
const pushRule = `rule_${"4".repeat(24)}`;
const held = (ruleId: string) => `Owner rule ${ruleId}:`;

/** The session's transcript, whose size names the start its parts' evidence belongs to. */
let transcriptPath = "";
let providerHome = "";
let calls = 0;
beforeEach(async () => {
  providerHome = await mkdtemp(resolve(tmpdir(), "lervo-recalled-actions-provider-"));
  await mkdir(join(providerHome, "projects"));
  transcriptPath = join(providerHome, "projects", `${SESSION}.jsonl`);
  await writeFile(transcriptPath, "");
  vi.stubEnv("CLAUDE_CONFIG_DIR", providerHome);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(providerHome, { recursive: true, force: true });
});

const session = (root: string) => readTerminalKnowledgeSession(root, PROVIDER, SESSION);

const writeRule = (root: string, ruleId: string, scope: string, body: string) =>
  writeFile(
    resolve(root, `docs/instructions/generated/${ruleId}.md`),
    `---\nlervo:\n  durableInstruction:\n    ruleId: ${ruleId}\n    scope:\n      ${scope}\n---\n\n# Rule\n\n${body}\n`,
  );

/** Settings whose session starts run the first `handlers` part handlers. */
async function writeSettings(root: string, handlers: number): Promise<void> {
  const hooks = Array.from({ length: handlers }, (_, index) => ({
    type: "command",
    command: `${terminalHookCommand(PROVIDER)} --rule-part ${index + 1}`,
  }));
  await mkdir(join(root, ".claude"), { recursive: true });
  await writeFile(
    join(root, ".claude/settings.json"),
    JSON.stringify({ hooks: { SessionStart: [{ matcher: "startup|clear|compact", hooks }] } }),
  );
}

/** One tool call: whether it was held, and everything the session was told at it. */
async function call(root: string, name: string, input: Record<string, unknown>) {
  calls += 1;
  const answer = await tool(root, name, input, {
    tool_use_id: `toolu_${calls}`,
    transcript_path: transcriptPath,
  });
  const told = answer.hookSpecificOutput;
  return {
    held: told?.permissionDecision === "deny",
    text: `${told?.permissionDecisionReason ?? ""}${told?.additionalContext ?? ""}`,
  };
}
const read = (root: string) => call(root, "Read", { file_path: join(root, "README.md") });

const prompt = (root: string) =>
  hook(root, [], {
    hook_event_name: "UserPromptSubmit",
    prompt: "Go on",
    transcript_path: transcriptPath,
  });

/** Empties the context and prints the first `handlers` parts of the start, in part order. */
async function compact(root: string, handlers = REPOSITORY_RULE_PART_HANDLERS): Promise<string[]> {
  await sessionStart(root, "compact", { transcript_path: transcriptPath });
  const texts: string[] = [];
  for (let part = 1; part <= handlers; part += 1) {
    const answer = await hook(root, ["--rule-part", String(part)], {
      hook_event_name: "SessionStart",
      source: "compact",
      transcript_path: transcriptPath,
    });
    texts.push(answer.hookSpecificOutput?.additionalContext ?? "");
  }
  return texts;
}

/** A session that committed: its first try brought the rule and was held, its second ran. */
async function committed(prepare: (root: string) => Promise<void> = async () => {}) {
  const root = await repository();
  await prepare(root);
  await sessionStart(root, "startup", { transcript_path: transcriptPath });
  const first = await call(root, "Bash", COMMIT);
  expect(first.held).toBe(true);
  expect(first.text).toContain(held(commitRule));
  expect((await call(root, "Bash", COMMIT)).held).toBe(false);
  await appendFile(transcriptPath, "{}\n");
  return root;
}

describe("the rules for actions a session took, after its context was emptied (ADR-1078)", () => {
  it.each([
    ["in the same turn", false],
    ["after a prompt", true],
  ])("come back with the start, so the next one runs at once %s", async (_when, prompted) => {
    const root = await committed();
    if (prompted) await prompt(root);
    const texts = await compact(root);
    expect(texts[0]).toContain(held(required));
    expect(texts[1]).toContain(COVER);
    expect(texts[1]).toContain("Use Conventional Commits.");
    expect(texts.join("")).not.toContain(held(pathRule));
    if (prompted) await prompt(root);
    const next = await call(root, "Bash", COMMIT);
    expect(next.held).toBe(false);
    expect(next.text).not.toContain(held(commitRule));
    expect((await session(root)).delivered[commitRule]).toBeDefined();
    // Every later emptying brings them again.
    await appendFile(transcriptPath, "{}\n");
    expect((await compact(root))[1]).toContain(held(commitRule));
  });

  it.each([
    ["no part", 0],
    ["only the part before theirs", 1],
  ])("still hold the act itself when the start printed %s", async (_what, handlers) => {
    const root = await committed();
    await compact(root, handlers);
    // A call beside the act in one response is no place for its rules: the act would run unread.
    const looked = await read(root);
    expect(looked.text).not.toContain(held(commitRule));
    expect((await session(root)).delivered[commitRule]).toBeUndefined();
    const next = await call(root, "Bash", COMMIT);
    expect(next.held).toBe(true);
    expect(next.text).toContain(held(commitRule));
    expect((await call(root, "Bash", COMMIT)).held).toBe(false);
  });

  it.each([
    ["an action of a kind it never took", pushRule, "Bash", { command: "git push origin main" }],
    ["a file write", pathRule, "Write", { file_path: "apps/new.ts", content: "x" }],
  ])("leave %s held until its own rule arrives", async (_what, ruleId, name, input) => {
    const root = await committed((at) =>
      writeRule(at, pushRule, "actions: [push]", "Push a branch, never main."),
    );
    expect((await compact(root)).join("")).not.toContain(held(ruleId));
    const looked = await read(root);
    expect(looked.text).not.toContain(held(ruleId));
    const file = "file_path" in input ? { file_path: join(root, input.file_path!) } : {};
    const next = await call(root, name, { ...input, ...file });
    expect(next.held).toBe(true);
    expect(next.text).toContain(held(ruleId));
    expect((await call(root, name, { ...input, ...file })).held).toBe(false);
  });

  // A checkout keeps the settings an older release wrote until it merges newer ones (ADR-1096).
  it.each([
    ["this release", REPOSITORY_RULE_PART_HANDLERS],
    ["an older release", 4],
  ])(
    "hold the act for those past the last part %s set, which says so",
    async (_whose, handlers) => {
      // One rule fills a part, and part 1 holds the rules for every action, so one is left over.
      const long = Array.from(
        { length: handlers },
        (_, index) => `rule_c${String(index).padStart(23, "0")}`,
      );
      const root = await repository();
      await writeSettings(root, handlers);
      for (const ruleId of long)
        await writeRule(root, ruleId, "actions: [commit]", "Keep parts apart. ".repeat(390));
      await sessionStart(root, "startup", { transcript_path: transcriptPath });
      const covering = [commitRule, ...long];
      for (let tries = 0; (await call(root, "Bash", COMMIT)).held; tries += 1)
        expect(tries).toBeLessThan(covering.length);
      await appendFile(transcriptPath, "{}\n");
      const texts = await compact(root, handlers);
      const unprinted = covering.filter((ruleId) => !texts.join("").includes(held(ruleId)));
      expect(unprinted).toHaveLength(1);
      expect(texts.at(-1)).toContain("or before the act they cover");
      const next = await call(root, "Bash", COMMIT);
      expect(next.held).toBe(true);
      expect(covering.filter((ruleId) => next.text.includes(held(ruleId)))).toEqual(unprinted);
      expect((await call(root, "Bash", COMMIT)).held).toBe(false);
    },
  );

  it("come after the rules for the files the session wrote, in the room they leave", async () => {
    const root = await committed();
    const edit = { file_path: join(root, "apps/a.ts") };
    while ((await call(root, "Edit", edit)).held);
    await appendFile(transcriptPath, "{}\n");
    const [, due, ...rest] = await compact(root);
    const order = ["an earlier command wrote (apps/a.ts)", held(pathRule), COVER, held(commitRule)];
    const places = order.map((text) => due!.indexOf(text));
    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((one, other) => one - other));
    expect(rest.join("")).toBe("");
    expect((await call(root, "Edit", edit)).held).toBe(false);
    expect((await call(root, "Bash", COMMIT)).held).toBe(false);
  });

  it("do not come to a session that took no action", async () => {
    const root = await repository();
    await sessionStart(root, "startup", { transcript_path: transcriptPath });
    await read(root);
    expect((await compact(root)).slice(1).join("")).toBe("");
  });
});

describe("the actions a stored session names", () => {
  const stored = (actionsTaken: unknown) =>
    parseKnowledgeSession(JSON.stringify({ schemaVersion: 1, actionsTaken })).actionsTaken;

  it("are the kinds this CLI knows, and none in a state written before it kept them", () => {
    expect(stored(["push", "teleport", "commit"])).toEqual(["commit", "push"]);
    expect(stored(["teleport"])).toBeUndefined();
    expect(stored("commit")).toBeUndefined();
    expect(stored(undefined)).toBeUndefined();
  });
});
