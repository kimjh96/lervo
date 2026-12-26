// A turn that begins in one checkout and ends in another: what its Stop, its declaration, and its
// settlement count, through the real hooks (pli_e009d231).
import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runCli } from "../src/main.js";
import { listTerminalTurnSettlements } from "../src/terminal-turn-settlement.js";
import { settleTerminalTurns } from "../src/terminal-turn-settlement-worker.js";
import { writeGoverningIndex } from "../src/turn-governance.js";
import { readTurnGovernance } from "../src/turn-governance-record.js";
import {
  removeTerminalHookRepositories,
  terminalEvents as events,
  terminalHook as hook,
  terminalHookRepository as repository,
} from "./terminal-hook-repository-fixture.js";

afterEach(removeTerminalHookRepositories);

const SESSION = "moved-session";
const nameNothing = (root: string) =>
  writeGoverningIndex(root, { documents: ["AGENTS.md"], entries: {}, truncated: [] });
const prompt = (cwd: string, turn: string) =>
  hook(cwd, {
    hook_event_name: "UserPromptSubmit",
    session_id: SESSION,
    turn_id: turn,
    prompt: "Raise the password limit.",
  });
const start = (cwd: string, source: string) =>
  hook(cwd, { hook_event_name: "SessionStart", session_id: SESSION, source });
const beforeTool = (cwd: string, tool: string, input: Record<string, unknown>) =>
  hook(
    cwd,
    {
      hook_event_name: "PreToolUse",
      session_id: SESSION,
      tool_name: tool,
      tool_input: input,
    },
    "--knowledge",
  );
const stop = (cwd: string, turn: string) =>
  hook(cwd, {
    hook_event_name: "Stop",
    session_id: SESSION,
    turn_id: turn,
    last_assistant_message: "Done.",
  });

/** The main checkout and a linked worktree, `side`, that both exist before the turn starts. */
async function checkouts() {
  const main = await repository(12);
  const side = resolve(main, "../side");
  execFileSync("git", ["-C", main, "worktree", "add", "-q", "-b", "side", side]);
  await nameNothing(main);
  return { main, side };
}

const edit = (checkout: string, path: string) =>
  writeFile(resolve(checkout, path), `export const changed = "${path}";\n`);

describe("the Stop of a turn that moved to another checkout", () => {
  it("counts what the turn wrote in both, and records the main checkout's change", async () => {
    const { main, side } = await checkouts();
    await prompt(main, "turn-1");
    await edit(main, "login.ts");
    await edit(side, "later.ts");
    await stop(side, "turn-1");
    const [turn] = (await readTurnGovernance(main))?.turns ?? [];
    expect(turn).toMatchObject({ changedCount: 2, codePathCount: 2, namedPathCount: 0 });
    expect(turn).not.toHaveProperty("untold");
    const changes = await events(main, ["repository.change.completed"]);
    expect(changes.map((change) => change.payload)).toMatchObject([{ changedPaths: ["login.ts"] }]);
  }, 60_000);

  it("counts edits left behind when the checkout it ended in is as the turn began", async () => {
    const { main, side } = await checkouts();
    await prompt(main, "turn-1");
    await edit(main, "login.ts");
    await stop(side, "turn-1");
    expect((await readTurnGovernance(main))?.turns).toMatchObject([{ changedCount: 1 }]);
    expect(await events(main, ["repository.change.completed"])).toHaveLength(1);
  }, 60_000);

  it("keeps the reason when no checkout holds the turn's snapshot", async () => {
    const { main, side } = await checkouts();
    await prompt(main, "turn-1");
    await edit(side, "later.ts");
    await rm(resolve(main, ".lervo/state/terminal-integration/prepared-snapshots"), {
      recursive: true,
    });
    await stop(side, "turn-1");
    const [turn] = (await readTurnGovernance(main))?.turns ?? [];
    expect(turn).toMatchObject({ changedCount: 0, untold: ["store_unavailable"] });
    expect(turn).not.toHaveProperty("codePathCount");
  }, 60_000);
});

describe("a turn that worked in another checkout and came back", () => {
  it("counts the file it wrote there with an editing tool", async () => {
    const { main, side } = await checkouts();
    await prompt(main, "turn-1");
    await edit(main, "login.ts");
    await beforeTool(main, "Write", { file_path: resolve(side, "later.ts"), content: "x" });
    await edit(side, "later.ts");
    await stop(main, "turn-1");
    const [turn] = (await readTurnGovernance(main))?.turns ?? [];
    expect(turn).toMatchObject({ changedCount: 2, codePathCount: 2 });
    expect(turn).not.toHaveProperty("untold");
    const changes = await events(main, ["repository.change.completed"]);
    expect(changes.map((change) => change.payload)).toMatchObject([{ changedPaths: ["login.ts"] }]);
  }, 60_000);

  it("says a change there is of unknown authorship when no editing tool named it", async () => {
    const { main, side } = await checkouts();
    await prompt(main, "turn-1");
    await edit(main, "login.ts");
    await beforeTool(main, "Bash", { command: `some-generator ${resolve(side, "later.ts")}` });
    await edit(side, "later.ts");
    await stop(main, "turn-1");
    expect((await readTurnGovernance(main))?.turns).toMatchObject([
      { changedCount: 1, untold: ["turn_authorship_unknown"] },
    ]);
  }, 60_000);

  it("says nothing of a checkout it only looked at, or one changed before it got there", async () => {
    const { main, side } = await checkouts();
    await prompt(main, "turn-1");
    await edit(main, "login.ts");
    await edit(side, "later.ts");
    // A file's change time has to be older than the moment the turn got there.
    await new Promise((passed) => setTimeout(passed, 50));
    await beforeTool(main, "Bash", { command: `some-reader ${resolve(side, "later.ts")}` });
    await stop(main, "turn-1");
    const [turn] = (await readTurnGovernance(main))?.turns ?? [];
    expect(turn).toMatchObject({ changedCount: 1 });
    expect(turn).not.toHaveProperty("untold");
  }, 60_000);

  it("keeps a reason when the notes of where it went cannot be read", async () => {
    const { main, side } = await checkouts();
    await prompt(main, "turn-1");
    await edit(main, "login.ts");
    await beforeTool(main, "Write", { file_path: resolve(side, "later.ts"), content: "x" });
    await edit(side, "later.ts");
    const notes = resolve(main, ".lervo/state/terminal-integration/turn-reached");
    await rm(notes, { recursive: true });
    await writeFile(notes, "not a directory");
    await stop(main, "turn-1");
    expect((await readTurnGovernance(main))?.turns).toMatchObject([
      { changedCount: 1, untold: ["store_unavailable"] },
    ]);
    // A turn the next prompt settles keeps the same reason.
    await prompt(main, "turn-2");
    await edit(main, "later.ts");
    await prompt(main, "turn-3");
    await nameNothing(main);
    expect(await settleTerminalTurns(main)).toBe(1);
    const turns = (await readTurnGovernance(main))?.turns ?? [];
    expect(turns.map((turn) => turn.untold)).toEqual([
      ["store_unavailable"],
      ["store_unavailable"],
    ]);
  }, 60_000);

  it("keeps the reason when the next prompt settles it", async () => {
    const { main, side } = await checkouts();
    await prompt(main, "turn-1");
    await edit(main, "login.ts");
    await beforeTool(main, "Write", { file_path: resolve(side, "later.ts"), content: "x" });
    await edit(side, "later.ts");
    await prompt(main, "turn-2");
    await nameNothing(main);
    expect(await settleTerminalTurns(main)).toBe(1);
    expect((await readTurnGovernance(main))?.turns).toMatchObject([
      { changedCount: 1, untold: ["next_turn_started"] },
    ]);
    // The next turn did not go there, so its own end says nothing of it.
    await edit(main, "later.ts");
    await stop(main, "turn-2");
    const turns = (await readTurnGovernance(main))?.turns ?? [];
    expect(turns).toHaveLength(2);
    expect(turns.filter((turn) => turn.untold !== undefined)).toHaveLength(1);
  }, 60_000);
});

describe("the settlement of a moved turn no Stop closed", () => {
  it("tells the checkout it began in, and why the other one is not told", async () => {
    const { main, side } = await checkouts();
    await prompt(main, "turn-1");
    await edit(main, "login.ts");
    await edit(side, "later.ts");
    await prompt(side, "turn-2");
    expect(await listTerminalTurnSettlements(main)).toMatchObject([
      { executionRoot: side, beganInDigest: expect.stringMatching(/^sha256:/u) },
    ]);
    await nameNothing(main);
    expect(await settleTerminalTurns(main)).toBe(1);
    expect((await readTurnGovernance(main))?.turns).toMatchObject([
      { changedCount: 1, untold: ["next_turn_started"] },
    ]);
    const changes = await events(main, ["repository.change.completed"]);
    expect(changes.map((change) => change.payload)).toMatchObject([{ changedPaths: ["login.ts"] }]);
  }, 60_000);

  it("settles the turn with nothing told when the checkout it began in is gone", async () => {
    const { main, side } = await checkouts();
    await prompt(side, "turn-1");
    await edit(main, "login.ts");
    execFileSync("git", ["-C", main, "worktree", "remove", "--force", side]);
    await start(main, "resume");
    await nameNothing(main);
    expect(await settleTerminalTurns(main)).toBe(1);
    expect((await readTurnGovernance(main))?.turns).toMatchObject([
      { changedCount: 0, untold: ["store_unavailable"] },
    ]);
  }, 60_000);

  it("keeps both checkouts' answers for the retry of a check that could not be recorded", async () => {
    const { main, side } = await checkouts();
    await prompt(main, "turn-1");
    await edit(main, "login.ts");
    await prompt(side, "turn-2");
    await nameNothing(main);
    // A directory where the record belongs, and a file where it would be moved aside to: it can be
    // neither read nor replaced.
    const governance = resolve(main, ".lervo/state/turn-governance.json");
    const setAside = resolve(main, ".lervo/state/knowledge/set-aside");
    await rm(governance, { force: true });
    await mkdir(governance);
    await mkdir(dirname(setAside), { recursive: true });
    await writeFile(setAside, "");
    await settleTerminalTurns(main);
    expect(await listTerminalTurnSettlements(main)).toMatchObject([
      {
        attempts: 1,
        owedCheck: {
          changedPaths: ["login.ts"],
          checkout: main,
          untold: [{ checkout: side, reason: "next_turn_started" }],
        },
      },
    ]);
    await rm(governance, { recursive: true });
    await rm(setAside);
    await settleTerminalTurns(main);
    expect((await readTurnGovernance(main))?.turns).toMatchObject([
      { changedCount: 1, untold: ["next_turn_started"] },
    ]);
  }, 60_000);
});

describe("a compaction inside a running turn", () => {
  it.each([
    ["in the checkout it began in", false],
    ["after it moved", true],
  ])(
    "leaves the turn to its own Stop %s",
    async (_where, moved) => {
      const { main, side } = await checkouts();
      const cwd = moved ? side : main;
      await prompt(main, "turn-1");
      await edit(main, "login.ts");
      await start(cwd, "compact");
      expect(await listTerminalTurnSettlements(main)).toEqual([]);
      await edit(main, "later.ts");
      await stop(cwd, "turn-1");
      const observed = await events(main, ["terminal.turn.observed"]);
      expect(observed).toHaveLength(1);
      expect(observed[0]?.payload).not.toMatchObject({ ending: "session_start" });
      expect((await readTurnGovernance(main))?.turns).toMatchObject([{ changedCount: 2 }]);
    },
    60_000,
  );
});

describe("the declaration of a moved turn", () => {
  it("says why the checkout it ended in is not assessed", async () => {
    const { main, side } = await checkouts();
    await prompt(main, "turn-1");
    await edit(side, "later.ts");
    const [context] = await events(main, ["terminal.context.prepared"]);
    const observation = String(context?.payload.observationId);
    const out: string[] = [];
    const err: string[] = [];
    const declaration = {
      taskMode: "change",
      canonicalizationDisposition: "canonical_sources_current",
      canonicalizationOutcome: {
        schemaVersion: 1,
        kind: "no_durable_change",
        summary: "The edit changes no documented rule.",
        reasonCode: "implementation_only",
        sourcePaths: ["AGENTS.md"],
      },
      knowledgeDisposition: "pending_background",
      deliberationDisposition: "not_requested",
      deliberationId: null,
    };
    const code = await runCli(
      ["terminal", "declare", "--provider", "claude", "--observation", observation, "--stdin"],
      {
        cwd: side,
        stdout: (message) => out.push(message),
        stderr: (message) => err.push(message),
        stdin: async () => JSON.stringify(declaration),
      },
    );
    expect(code, err.join("")).toBe(0);
    expect(out.join("")).toContain(`canonicalization: not_assessed (the turn began in ${main})`);
  }, 60_000);
});
