// ADR-0852, section 5 through the real CLI: a query run is recorded whatever it came to, and the
// turn's `Stop` says which selected sources the turn read itself, or why that is unknown.
import { execFile } from "node:child_process";
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { runCli } from "../src/main.js";
import { unmanagedTerminalCoordinates } from "../src/terminal-event-coordinates.js";
import type { TerminalLifecycleInspection } from "../src/terminal-hook-contract.js";
import { recordObservedTerminalTurn } from "../src/terminal-stop-observation.js";
import { readTurnGovernance } from "../src/turn-governance-record.js";
import { documentIdForPath } from "@lervo/context";
import { storeGoverningIndex } from "./governing-index-fixture.js";
import {
  removeTerminalHookRepositories,
  terminalEvents,
  terminalHook,
  terminalHookRepository,
} from "./terminal-hook-repository-fixture.js";

const homes: string[] = [];
afterEach(async () => {
  await removeTerminalHookRepositories();
  await Promise.all(homes.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const session = { session_id: "knowledge-use-session", turn_id: "turn-1" };

/** A Claude transcript inside a Claude home the test owns. */
async function claudeTranscript(): Promise<string> {
  const home = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-claude-home-")));
  homes.push(home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", home);
  const directory = resolve(home, "projects", "repository");
  await mkdir(directory, { recursive: true });
  const path = resolve(directory, "session.jsonl");
  await writeFile(path, "");
  return path;
}

/** Claude Code's lines for a tool call of the assistant message `id` and the result it showed. */
const called = (id: string, name: string, input: Record<string, unknown>, content = "1\tshown") =>
  [
    {
      type: "assistant",
      message: { id, content: [{ type: "tool_use", id: `tu_${id}`, name, input }] },
    },
    {
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: `tu_${id}`, content }] },
    },
  ]
    .map((line) => `${JSON.stringify(line)}\n`)
    .join("");

const git = promisify(execFile);
async function commitAll(root: string): Promise<void> {
  const identity = ["-c", "user.email=t@example.invalid", "-c", "user.name=T"];
  await git("git", ["-C", root, "add", "-A"]);
  await git("git", [...identity, "-C", root, "commit", "-qm", "rules", "--no-verify"]);
}

async function query(root: string, sentence: string) {
  const err: string[] = [];
  const code = await runCli(["knowledge", "query", sentence, "--root", root], {
    cwd: root,
    stdout: () => undefined,
    stderr: (message) => err.push(message),
  });
  return { code, stderr: err.join("") };
}

/**
 * One prompt and its `Stop`. In between, the agent queries knowledge inside the turn, so the turn
 * selects sources, then reads each of them and one more file with its read tool.
 */
async function promptReadAndStop(schema: number, transcriptPath: string | null) {
  const root = await terminalHookRepository(schema);
  const transcript = transcriptPath === null ? {} : { transcript_path: transcriptPath };
  await terminalHook(root, {
    hook_event_name: "UserPromptSubmit",
    ...session,
    ...transcript,
    prompt: "Raise the password limit in login.ts.",
  });
  vi.stubEnv("CLAUDE_CODE_SESSION_ID", session.session_id);
  await query(root, "How should agents use repository knowledge?");
  vi.stubEnv("CLAUDE_CODE_SESSION_ID", undefined);
  const pointers = [
    ...(await terminalEvents(root, ["terminal.context.prepared"])).flatMap(
      (event) => (event.payload.selectedPointers ?? []) as { path: string }[],
    ),
    ...(await terminalEvents(root, ["context.selected"])).map(
      (event) => event.payload as { path: string },
    ),
  ];
  if (transcriptPath !== null)
    await appendFile(
      transcriptPath,
      [
        ...pointers.map((pointer, index) =>
          called(`msg_${index}`, "Read", { file_path: resolve(root, pointer.path) }),
        ),
        called("msg_l", "Read", { file_path: resolve(root, "login.ts") }),
        called("msg_c", "Bash", { command: "cat AGENTS.md" }),
      ].join(""),
    );
  await terminalHook(root, {
    hook_event_name: "Stop",
    ...session,
    ...transcript,
    last_assistant_message: "Done.",
  });
  const [turn] = await terminalEvents(root, ["terminal.turn.observed"]);
  const [run] = await terminalEvents(root, ["knowledge.query.answered"]);
  return { root, pointers, turn: turn!, run };
}

it("records the selected sources a turn read through its read tool at writer schema 28", async () => {
  const { pointers, turn, run } = await promptReadAndStop(28, await claudeTranscript());
  expect(pointers.length).toBeGreaterThan(0);
  // The query inside the turn names the turn it answered.
  expect(run!.actor).toEqual({ kind: "agent", provider: "claude" });
  expect(run!.payload).toMatchObject({
    providerSessionDigest: turn.payload.providerSessionDigest,
    contextEventId: turn.payload.contextEventId,
    outcome: "answered",
  });
  expect(turn.schemaVersion).toBe(28);
  expect(turn.payload.loaded).toEqual({
    origin: "agent_read",
    status: "observed",
    documentIds: [...new Set(pointers.map((pointer) => documentIdForPath(pointer.path)))],
    readCount: new Set([...pointers.map((pointer) => pointer.path), "login.ts"]).size,
  });
}, 60_000);

it("tells the governance check that a turn opened the part that names the file it changed (ADR-1132)", async () => {
  const LIMIT = "src/limit.ts";
  const PART = `The password limit lives in \`${LIMIT}\` and nowhere else.`;
  const judged = async (output: string) => {
    const transcriptPath = await claudeTranscript();
    const root = await terminalHookRepository(28);
    // Lines before the part, so that showing the part alone shows no run of the source.
    const others = ["first", "second", "third"].map((at) => `The ${at} rule speaks of others.`);
    await appendFile(resolve(root, "AGENTS.md"), ["", ...others, "", PART, ""].join("\n"));
    await mkdir(resolve(root, "src"));
    await writeFile(resolve(root, LIMIT), "export const maximum = 64;\n");
    await commitAll(root);
    const turn = { ...session, transcript_path: transcriptPath };
    await terminalHook(root, { hook_event_name: "UserPromptSubmit", ...turn, prompt: "Raise it." });
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", session.session_id);
    await query(root, "How should agents use repository knowledge?");
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", undefined);
    await appendFile(
      transcriptPath,
      called("msg_g", "Bash", { command: `grep -n ${LIMIT} AGENTS.md` }, output),
    );
    await writeFile(resolve(root, LIMIT), "export const maximum = 128;\n");
    // A query may refresh the index, so the names this turn is judged by are stored after it.
    await storeGoverningIndex(root, { "AGENTS.md": [LIMIT] });
    await terminalHook(root, {
      hook_event_name: "Stop",
      ...turn,
      last_assistant_message: "Done.",
    });
    return (await readTurnGovernance(root))?.turns;
  };
  expect(await judged(`9:${PART}`)).toMatchObject([{ governingCount: 1, missedCount: 0 }]);
  expect(await judged("AGENTS.md")).toMatchObject([{ governingCount: 1, missedCount: 1 }]);
}, 60_000);

it("names the reads unknown when the turn's start in a transcript is not known", async () => {
  const { turn } = await promptReadAndStop(28, null);
  expect(turn.payload.loaded).toEqual({
    origin: "agent_read",
    status: "unknown",
    reason: "turn_start_unknown",
  });
}, 60_000);

it("records no reads below writer schema 28", async () => {
  const { turn } = await promptReadAndStop(27, await claudeTranscript());
  expect(turn.schemaVersion).toBeLessThan(28);
  expect(turn.payload).not.toHaveProperty("loaded");
}, 60_000);

it("records each query run with its purpose's digest and never its sentence", async () => {
  for (const variable of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID"])
    vi.stubEnv(variable, undefined);
  const root = await terminalHookRepository(28);
  const sentence = "Raise the password limit in login.ts.";
  const run = await query(root, sentence);
  expect(run.stderr).not.toContain("could not record");
  const [recorded, ...rest] = await terminalEvents(root, ["knowledge.query.answered"]);
  expect(rest).toEqual([]);
  expect(recorded!.schemaVersion).toBe(28);
  expect(recorded!.actor).toEqual({ kind: "user" });
  expect(recorded!.payload).toMatchObject({
    providerSessionDigest: null,
    providerTurnDigest: null,
    contextEventId: null,
    purposeDigest: sha256(sentence),
  });
  expect(["answered", "no_sources", "context_budget_exceeded", "failed"]).toContain(
    recorded!.payload.outcome,
  );
  expect(JSON.stringify(recorded!.payload)).not.toContain("password");
}, 60_000);

it("records no query run below writer schema 28, and says no record failed", async () => {
  const root = await terminalHookRepository(27);
  const run = await query(root, "Raise the password limit in login.ts.");
  // Below the writer is a decision, not a failed write: nothing is appended and nothing is named.
  expect(run.stderr).not.toContain("could not record");
  expect(await terminalEvents(root, ["knowledge.query.answered"])).toEqual([]);
}, 60_000);

it("never takes an earlier prompt's open-turn marker as a later-closing turn's start", async () => {
  const transcriptPath = await claudeTranscript();
  const root = await terminalHookRepository(28);
  const first = { ...session, transcript_path: transcriptPath };
  await terminalHook(root, {
    hook_event_name: "UserPromptSubmit",
    ...first,
    prompt: "Raise the password limit in login.ts.",
  });
  await appendFile(
    transcriptPath,
    called("msg_l", "Read", { file_path: resolve(root, "login.ts") }),
  );
  // A second prompt opens its own marker before the first turn's `Stop` arrives.
  await terminalHook(root, {
    hook_event_name: "UserPromptSubmit",
    ...first,
    turn_id: "turn-2",
    prompt: "Also update the release notes.",
  });
  await terminalHook(root, {
    hook_event_name: "Stop",
    ...first,
    last_assistant_message: "Done.",
  });
  const turns = await terminalEvents(root, ["terminal.turn.observed"]);
  const contexts = await terminalEvents(root, ["terminal.context.prepared"]);
  expect(contexts).toHaveLength(2);
  const closed = turns.find((turn) => turn.payload.contextEventId === contexts[0]!.eventId);
  expect(closed!.payload.loaded).toEqual({
    origin: "agent_read",
    status: "unknown",
    reason: "turn_start_unknown",
  });
}, 60_000);

it("reads a turn's query runs only when the turn is proven its own", async () => {
  const queried = async (remove: boolean) => {
    const root = await terminalHookRepository(28);
    const providerSessionId = session.session_id;
    await terminalHook(root, {
      hook_event_name: "UserPromptSubmit",
      session_id: providerSessionId,
      prompt: "Raise the password limit in login.ts.",
    });
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", providerSessionId);
    await query(root, "How should agents use repository knowledge?");
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", undefined);
    expect(await terminalEvents(root, ["knowledge.query.answered"])).toHaveLength(1);
    // Without its own open-turn marker the turn is not proven, so a later prompt's runs could be
    // matched to it: whether it queried is unknown, never "ran" or "none".
    if (remove)
      await rm(resolve(root, ".lervo/state/terminal-integration/open-turns"), {
        recursive: true,
        force: true,
      });
    const [prepared] = await terminalEvents(root, ["terminal.context.prepared"]);
    const unchanged = sha256("unchanged repository");
    const hookInput = {
      event: "Stop" as const,
      providerSessionId,
      providerTurnId: null,
      stopHookActive: false,
      lastAssistantMessage: "Done.",
    };
    return (
      await recordObservedTerminalTurn({
        root,
        provider: "claude",
        coordinates: unmanagedTerminalCoordinates("claude", hookInput),
        hookInput,
        lifecycle: {
          status: "current",
          workspace: null,
          repositoryChange: { beforeRevision: unchanged, afterRevision: unchanged, changed: false },
        } as TerminalLifecycleInspection,
        workspaceCheckpointEventId: null,
        contextEventId: prepared!.eventId,
        occurredAt: new Date().toISOString(),
        environment: {},
      })
    )?.query;
  };
  expect(await queried(false)).toBe("ran");
  expect(await queried(true)).toBe("unknown");
}, 60_000);
