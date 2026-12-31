// ADR-1075: the titles of the rules for every reply end a batch of tool calls once, and a call's own
// answer leaves them out only where the batch hook is registered and was seen to run.
import { lstat, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { BATCH_HOOK_VARIABLE, EVERY_REPLY_RULE_TITLES_HEADING } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { everyReplyCheckout } from "./every-reply-fixture.js";
import { deliveries, selectWriter } from "./knowledge-delivery-fixture.js";
import { ruleId } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let state: string;
/** What the hooks of one test wrote to standard error. */
const stderr: string[] = [];
beforeEach(async () => {
  stderr.length = 0;
  state = await mkdtemp(resolve(tmpdir(), "lervo-batch-ending-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const TITLES = `${EVERY_REPLY_RULE_TITLES_HEADING}\n- Keep replies short`;

/** The text a hook run gives the model: added context, or a deny's reason; "" for nothing. */
async function hook(
  root: string,
  flags: string[],
  input: Record<string, unknown>,
  provider = "claude",
): Promise<string> {
  const stdout: string[] = [];
  const code = await runTerminalHookCommand(
    ["--provider", provider, "--contract", "2", ...flags],
    {
      cwd: root,
      stdin: async () => JSON.stringify({ session_id: "session-1", cwd: root, ...input }),
      stdout: (message) => stdout.push(message),
      stderr: (message) => stderr.push(message),
    },
    { createTerminalStageObservation: () => new DisabledTerminalStageObservation() },
  );
  expect(code).toBe(0);
  const text = stdout.join("");
  if (text === "") return "";
  const { hookSpecificOutput: output } = JSON.parse(text) as {
    hookSpecificOutput: { additionalContext?: string; permissionDecisionReason?: string };
  };
  return output.additionalContext ?? output.permissionDecisionReason ?? "";
}

const call = (name: string, toolInput: Record<string, unknown>, more = {}) => ({
  hook_event_name: "PreToolUse",
  tool_name: name,
  tool_input: toolInput,
  tool_use_id: `toolu_${name}`,
  ...more,
});
/** Runs `work` as a hook whose settings run the batch hook too, as its command's variable says. */
async function beside<T>(work: () => Promise<T>): Promise<T> {
  vi.stubEnv(BATCH_HOOK_VARIABLE, "1");
  try {
    return await work();
  } finally {
    vi.unstubAllEnvs();
  }
}
const readAlone = (root: string) =>
  hook(root, ["--knowledge"], call("Read", { file_path: "README.md" }));
const read = (root: string, more = {}) =>
  beside(() => hook(root, ["--knowledge"], call("Read", { file_path: "README.md" }, more)));
const fetchAlone = (root: string) =>
  hook(root, ["--every-reply"], call("WebFetch", { url: "https://x" }));
const fetchPage = (root: string) => beside(() => fetchAlone(root));
const batchEnd = (root: string, more = {}) =>
  hook(root, ["--every-reply"], { hook_event_name: "PostToolBatch", tool_calls: [], ...more });

it("gives a batch the titles once, after its calls, and on the calls until it is seen", async () => {
  const root = await everyReplyCheckout(roots, [ruleId]);
  // Nothing has shown yet that this provider runs the batch hook, so the calls keep the titles.
  expect(await read(root)).toContain(TITLES);
  expect(await fetchPage(root)).toBe(TITLES);
  expect(await batchEnd(root)).toBe(TITLES);

  expect(await read(root)).not.toContain(EVERY_REPLY_RULE_TITLES_HEADING);
  expect(await fetchPage(root)).toBe("");
  expect(await batchEnd(root)).toBe(TITLES);
});

it("gives a call in another directory the same, since a batch may change directory", async () => {
  const root = await everyReplyCheckout(roots, [ruleId]);
  await batchEnd(tmpdir(), { cwd: tmpdir() });
  expect(await read(root)).not.toContain(EVERY_REPLY_RULE_TITLES_HEADING);
  expect(await batchEnd(root)).toBe(TITLES);
});

it("keeps the titles on each call under settings that register no batch hook", async () => {
  const root = await everyReplyCheckout(roots, [ruleId]);
  await batchEnd(root);
  expect((await readAlone(root)).endsWith(TITLES)).toBe(true);
  expect(await fetchAlone(root)).toBe(TITLES);
});

it("sees the provider again after a resume, and only then", async () => {
  const root = await everyReplyCheckout(roots, [ruleId]);
  await batchEnd(root);
  await hook(root, [], { hook_event_name: "SessionStart", source: "compact" });
  expect(await fetchPage(root)).toBe("");
  await hook(root, [], { hook_event_name: "SessionStart", source: "resume", agent_id: "sub" });
  expect(await fetchPage(root)).toBe("");
  await hook(root, [], { hook_event_name: "SessionStart", source: "resume" });
  expect(await fetchPage(root)).toBe(TITLES);
  await batchEnd(root);
  expect(await fetchPage(root)).toBe("");
});

it("ends a batch with the titles though its mark went after its calls left them out", async () => {
  const root = await everyReplyCheckout(roots, [ruleId]);
  await batchEnd(root);
  expect(await fetchPage(root)).toBe("");
  await hook(root, [], { hook_event_name: "SessionStart", source: "resume" });
  expect(await batchEnd(root)).toBe(TITLES);
});

it("keeps another session's calls and Codex's as they were", async () => {
  const root = await everyReplyCheckout(roots, [ruleId]);
  await batchEnd(root);
  expect(await read(root, { session_id: "session-2" })).toContain(TITLES);
  const codex = await hook(root, ["--knowledge"], call("Bash", { command: "ls" }), "codex");
  expect(codex.endsWith(TITLES)).toBe(true);
});

it("keeps the titles on each call when the mark cannot be written", async () => {
  const root = await everyReplyCheckout(roots, [ruleId]);
  await writeFile(join(state, "batch-hook-seen"), "not a directory");
  expect(await batchEnd(root)).toBe(TITLES);
  expect(stderr.join("")).toMatch(/^batch_hook_mark_failed \([A-Z]+\): Lervo could not keep/u);
  expect(await fetchPage(root)).toBe(TITLES);
});

it("records the titles that end a call's batch on the call, as its own answer's were", async () => {
  const root = await everyReplyCheckout(roots, [ruleId]);
  await selectWriter(root, 31);
  await batchEnd(root);
  await read(root);
  const forms = (await deliveries(root)).flatMap(({ ruleForms }) => ruleForms as object[]);
  expect(forms).toContainEqual({ ruleId, form: "title" });
});

it("keeps the mark of a session at work, however long ago it began", async () => {
  const root = await everyReplyCheckout(roots, [ruleId]);
  await batchEnd(root);
  const marks = join(state, "batch-hook-seen");
  const [mark] = await readdir(marks);
  await utimes(join(marks, mark!), 1, 1);
  await batchEnd(root);
  const younger = Array.from({ length: 512 }, (_, index) => join(marks, `other-${index}`));
  await Promise.all(younger.map((path) => writeFile(path, "")));
  await Promise.all(younger.map((path) => utimes(path, 2, 2)));
  await batchEnd(root, { session_id: "session-2" });
  expect(await readdir(marks)).toContain(mark);
});

it("leaves a mark younger than an hour as it is", async () => {
  const root = await everyReplyCheckout(roots, [ruleId]);
  await batchEnd(root);
  const marks = join(state, "batch-hook-seen");
  const [mark] = await readdir(marks);
  // Linux may give back a time with milliseconds a microsecond early, so a whole second is written.
  const halfHourAgo = new Date(Math.floor(Date.now() / 1000 - 30 * 60) * 1000);
  await utimes(join(marks, mark!), halfHourAgo, halfHourAgo);
  expect(await batchEnd(root)).toBe(TITLES);
  expect((await lstat(join(marks, mark!))).mtimeMs).toBe(halfHourAgo.getTime());
});

it("keeps a bounded number of marks, the newest", async () => {
  const root = await everyReplyCheckout(roots, [ruleId]);
  await batchEnd(root);
  const marks = join(state, "batch-hook-seen");
  const old = Array.from({ length: 512 }, (_, index) => join(marks, `old-${index}`));
  await Promise.all(old.map((path) => writeFile(path, "")));
  await Promise.all(old.map((path) => utimes(path, 1, 1)));
  await batchEnd(root, { session_id: "session-2" });
  expect(await readdir(marks)).toHaveLength(384);
  expect(await fetchPage(root)).toBe("");
});
