// pli_54d25086: what the context held before a prompt's answer stays marked whatever comes of that
// answer. The evidence of the rules a session start printed is read once, so a mark lost with the
// answer would bring every one of them a second time.
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { REPOSITORY_RULE_PART_HANDLERS, terminalHookCommand } from "@lervo/repository-knowledge";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeSessionPromptEvidence } from "../src/session-prompt-evidence.js";
import { terminalContextEnvironment } from "../src/terminal-context-request.js";
import { servedTerminalContextRun } from "../src/terminal-context-serve.js";
import { keepHookStores } from "../src/terminal-kept-knowledge-stores.js";
import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import {
  commitRule,
  hook,
  pathRule,
  repository,
  required,
  sessionStart,
  tool,
} from "./knowledge-delivery-fixture.js";

/** What the context server holds open from one hook to the next. */
const stores = keepHookStores();
afterAll(() => stores.close());

const SESSION = "session-1";
const RULE = `Owner rule ${required}:`;

let providerHome = "";
let transcriptPath = "";
beforeEach(async () => {
  providerHome = await mkdtemp(resolve(tmpdir(), "lervo-prompt-carried-"));
  transcriptPath = join(providerHome, "projects", `${SESSION}.jsonl`);
  await mkdir(join(providerHome, "projects"));
  await writeFile(transcriptPath, "");
  vi.stubEnv("CLAUDE_CONFIG_DIR", providerHome);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(providerHome, { recursive: true, force: true });
});

/** A session whose start printed the one owner rule there is, through its part handlers. */
async function started(): Promise<string> {
  const root = await repository();
  for (const rule of [pathRule, commitRule])
    await rm(join(root, `docs/instructions/generated/${rule}.md`));
  const hooks = Array.from({ length: REPOSITORY_RULE_PART_HANDLERS }, (_, index) => ({
    type: "command",
    command: `${terminalHookCommand("claude")} --rule-part ${index + 1}`,
  }));
  await mkdir(join(root, ".claude"), { recursive: true });
  await writeFile(
    join(root, ".claude/settings.json"),
    JSON.stringify({ hooks: { SessionStart: [{ matcher: "startup", hooks }] } }),
  );
  await sessionStart(root, "startup", { transcript_path: transcriptPath });
  let printed = "";
  for (let part = 1; part <= REPOSITORY_RULE_PART_HANDLERS; part += 1) {
    const answer = await hook(root, ["--rule-part", String(part)], {
      hook_event_name: "SessionStart",
      source: "startup",
      transcript_path: transcriptPath,
    });
    printed += answer.hookSpecificOutput?.additionalContext ?? "";
  }
  expect(printed).toContain(RULE);
  await appendFile(transcriptPath, "{}\n");
  return root;
}

const promptOf = (root: string) => ({
  hook_event_name: "UserPromptSubmit",
  prompt: "Go on",
  transcript_path: transcriptPath,
  session_id: SESSION,
  cwd: root,
});
const ask = async (root: string) =>
  (await hook(root, [], promptOf(root))).hookSpecificOutput?.additionalContext ?? "";
const read = async (root: string) =>
  (
    await tool(
      root,
      "Read",
      { file_path: join(root, "README.md") },
      { tool_use_id: "toolu_1", transcript_path: transcriptPath },
    )
  ).hookSpecificOutput?.additionalContext ?? "";

describe("the rules a session start printed", () => {
  it("come again neither at the first tool call nor at the second prompt", async () => {
    const root = await started();
    expect(await ask(root)).not.toContain(RULE);
    expect(await read(root)).not.toContain(RULE);
    expect(await ask(root)).not.toContain(RULE);
  });

  it("come again neither way when the first prompt's hook had ended", async () => {
    const root = await started();
    const run = servedTerminalContextRun(resolve(root, "no-store"), stores);
    const answer = await run(
      {
        version: 1,
        kind: "prompt",
        runtime: `sha256:${"a".repeat(64)}`,
        cwd: root,
        args: ["--provider", "claude", "--contract", "2"],
        environment: terminalContextEnvironment(process.env),
        elapsed: 0,
        input: JSON.stringify(promptOf(root)),
      },
      () => false,
    );
    await answer.drain?.();
    expect(await ask(root)).not.toContain(RULE);
    expect(await read(root)).not.toContain(RULE);
  });
});

describe("a rule of the launch that no longer applies", () => {
  const gone = `rule_${"9".repeat(24)}`;
  const launchId = `lch_${"a".repeat(24)}`;
  const launched = async (): Promise<string> => {
    const root = await repository();
    await writeSessionPromptEvidence({
      evidenceRoot: root,
      provider: "claude",
      providerSessionId: SESSION,
      launchId,
      rules: [{ ruleId: gone, contentHash: "sha256:gone" }],
      instructionsDigest: "sha256:none",
      now: new Date(),
    });
    return root;
  };

  it("is told in full after a call that was held, whose answer did not say so", async () => {
    const root = await launched();
    vi.stubEnv("LERVO_LAUNCH_ID", launchId);
    const commit = { tool_use_id: "toolu_0", transcript_path: transcriptPath };
    const held = await tool(root, "Bash", { command: "git commit -m x" }, commit);
    expect(held.hookSpecificOutput?.permissionDecision).toBe("deny");
    expect(held.hookSpecificOutput?.permissionDecisionReason).not.toContain(gone);
    expect(await read(root)).toContain(`Owner rule ${gone} in this session's system prompt`);
  });

  it("is told in full until an answer that says so goes out", async () => {
    const root = await launched();
    const marks: (() => Promise<void>)[] = [];
    const deliver = async (at: string) =>
      (
        await deliverTerminalKnowledge({
          evidenceRoot: root,
          executionRoot: root,
          provider: "claude",
          providerSessionId: SESSION,
          calls: [{ kind: "read", paths: [] }],
          characterLimit: 1500,
          occasion: at,
          agentId: null,
          deadlineMs: Number.POSITIVE_INFINITY,
          now: new Date(),
          environment: { LERVO_LAUNCH_ID: launchId },
          holdMark: (mark) => void marks.push(mark),
        })
      ).text ?? "";
    expect(await deliver("first")).toContain("do not follow it");
    expect(await deliver("second")).toContain("do not follow it");
    await marks.at(-1)!();
    expect(await deliver("third")).toContain(`No longer applies: ${gone}`);
  });
});
