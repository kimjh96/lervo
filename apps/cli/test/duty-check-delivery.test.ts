import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { dutyCheckStore } from "@lervo/repository-knowledge-runtime";
import { withSqliteFileLock } from "@lervo/sqlite-connection";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { dutyCheckAfterAnswer, dutyCheckRequest } from "../src/duty-check-delivery.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { runKnowledgeDuties } from "../src/knowledge-duties-command.js";
import { openTerminalTurn } from "../src/terminal-open-turns.js";
import {
  afterFixtureCommit,
  commitFile,
  commitRule,
  io,
  pathRule,
  repository,
  required,
  sessionStart,
  tool,
} from "./knowledge-delivery-fixture.js";

/**
 * What a test adds to the time the record may take. A busy host can need more than the real budget,
 * so only the test of that budget runs with it.
 */
const AMPLE_MS = 60_000;
const budget = vi.hoisted(() => ({ addedMs: 0 }));
vi.mock("../src/terminal-hook-budget.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/terminal-hook-budget.js")>();
  const withinTerminalDeadline: typeof real.withinTerminalDeadline = (deadlineMs, name, ...rest) =>
    real.withinTerminalDeadline(
      name === "duty_check" ? deadlineMs + budget.addedMs : deadlineMs,
      name,
      ...rest,
    );
  return { ...real, withinTerminalDeadline };
});
beforeEach(() => {
  budget.addedMs = AMPLE_MS;
});

const SESSION = "session-1";
const AGENT = `agt_${"d".repeat(24)}`;
/** A turn the trial `trial-1` puts in each arm. */
const TURNS = { ask: "evt_turn0000", control: "evt_turn0001" };
const TITLES: Record<string, string> = {
  [pathRule]: "Keep CLI modules small",
  [commitRule]: "Follow the commit convention",
};
const STATE = ".lervo/state/knowledge/duty-check";
/** Longer than the 300 ms the record may add to a hook. */
const PAST_BUDGET_MS = 400;

interface Setting {
  arm?: keyof typeof TURNS | null;
  trial?: "running" | "ended" | null;
}

/** An agent's session in a repository whose edits and commits a rule covers. */
async function agentSession({ arm = "ask", trial = "running" }: Setting = {}) {
  const root = await repository(23);
  const now = Date.now();
  const at = (offset: number) => new Date(now + offset).toISOString();
  await recordHostedLaunch(hostedLaunchRecordsPath(), {
    schemaVersion: 1,
    workspaceId: `wsp_${"e".repeat(24)}`,
    sessionId: SESSION,
    provider: "claude",
    projectId: "prj_knowledgedeliv1",
    branch: "main",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: at(0),
    agentId: AGENT,
  });
  await sessionStart(root, "startup");
  if (trial !== null)
    await dutyCheckStore.writeTrial(root, {
      id: "trial-1",
      startedAt: at(-60_000),
      endsAt: at(trial === "running" ? 3_600_000 : -1_000),
    });
  if (arm !== null)
    await openTerminalTurn(root, {
      provider: "claude",
      providerSessionDigest: sha256(`claude\0${SESSION}`),
      providerTurnDigest: null,
      contextEventId: TURNS[arm],
      openedAt: at(0),
    });
  let calls = 0;
  /** What the hook tells the agent for one call, with the call's own decision. */
  const call = async (
    name: string,
    input: Record<string, unknown>,
    extra: Record<string, unknown> = {},
  ) => {
    const { hookSpecificOutput: answer = {} } = await tool(root, name, input, {
      tool_use_id: `toolu_${(calls += 1)}`,
      transcript_path: resolve(root, "session.jsonl"),
      ...extra,
    });
    const denied = answer.permissionDecision === "deny";
    return {
      denied,
      text: (denied ? answer.permissionDecisionReason : answer.additionalContext) ?? "",
    };
  };
  const edit = { file_path: resolve(root, "apps/a.ts"), old_string: "{}", new_string: "{ }" };
  return {
    root,
    call,
    edit: (extra?: Record<string, unknown>) => call("Edit", edit, extra),
    commit: () => call("Bash", { command: "git commit -m 'feat: a'" }),
    read: async () => dutyCheckStore.readTurns(root, "trial-1"),
  };
}
const asked = (id: string) => dutyCheckRequest({ id, title: TITLES[id]! });

describe("the pre-tool hook during a duty check trial (ADR-0974)", () => {
  it("asks for the duties of each text it gives at a step, once", async () => {
    const { edit, commit, read } = await agentSession();
    const edited = await edit();
    expect(edited.text).toContain("Split CLI modules by responsibility.");
    expect(edited.text).toContain(asked(pathRule));
    const committed = await commit();
    expect(committed.denied).toBe(true);
    expect(committed.text).toContain(asked(commitRule));
    expect((await commit()).text).not.toContain("lervo knowledge duties");
    const { turns } = await read();
    expect(turns).toMatchObject([
      {
        key: TURNS.ask,
        agentId: AGENT,
        arm: "ask",
        places: [
          { entry: { kind: "rule", id: pathRule }, toolUseId: "toolu_1", duties: null },
          { entry: { kind: "rule", id: commitRule }, toolUseId: "toolu_2", decision: "deny" },
        ],
      },
    ]);
  });

  it("asks beside a call that runs, for the rule of a file an earlier command wrote", async () => {
    const { root, call, read } = await agentSession();
    const command = "node gen.js && git add -A && git commit -qm 'feat: n'";
    expect((await call("Bash", { command })).denied).toBe(true);
    await afterFixtureCommit();
    expect((await call("Bash", { command })).denied).toBe(false);
    await commitFile(root, "apps/n.ts", "x");
    const answer = await call("Bash", { command: "git status" });
    expect(answer.denied).toBe(false);
    expect(answer.text).toContain("Split CLI modules by responsibility.");
    expect(answer.text).toContain(asked(pathRule));
    expect((await read()).turns).toMatchObject([
      {
        places: [
          { entry: { id: commitRule }, decision: "deny" },
          { entry: { id: pathRule }, toolUseId: "toolu_3", decision: "context" },
        ],
      },
    ]);
  });

  it("gives a control turn the same answer without the request, and records the place", async () => {
    const asking = await (await agentSession()).edit();
    const { edit, read } = await agentSession({ arm: "control" });
    const answer = await edit();
    expect(answer.denied).toBe(asking.denied);
    expect(answer.text).toBe(asking.text.replace(`\n\n${asked(pathRule)}`, ""));
    expect((await read()).turns).toMatchObject([
      { arm: "control", places: [{ entry: { id: pathRule }, duties: null }] },
    ]);
  });

  it.each<[string, Setting]>([
    ["no trial was started", { trial: null }],
    ["the trial ended", { trial: "ended" }],
  ])("asks and records nothing when %s", async (_name, setting) => {
    const { edit, read } = await agentSession(setting);
    expect((await edit()).text).not.toContain("lervo knowledge duties");
    expect(await read()).toMatchObject({ turns: [], outside: { unnamedTurn: 0 } });
  });

  it("leaves out a subagent's call, a read, and a call whose transcript is unknown", async () => {
    const { call, edit, root, read } = await agentSession();
    const file_path = resolve(root, "apps/a.ts");
    expect((await call("Read", { file_path })).text).not.toContain("lervo knowledge duties");
    const { edit: ofSubagent, read: afterSubagent } = await agentSession();
    expect((await ofSubagent({ agent_id: "sub-1" })).text).not.toContain("knowledge duties");
    expect((await edit({ transcript_path: undefined })).text).not.toContain("knowledge duties");
    expect((await read()).turns).toEqual([]);
    expect((await afterSubagent()).turns).toEqual([]);
  });

  it("counts an answer whose turn it cannot name outside both arms", async () => {
    const { edit, read } = await agentSession({ arm: null });
    expect((await edit()).text).not.toContain("lervo knowledge duties");
    expect(await read()).toMatchObject({ turns: [], outside: { unnamedTurn: 1 } });
  });

  it("still gives the rule when the trial's state does not read", async () => {
    const { root, edit } = await agentSession({ trial: null });
    await mkdir(resolve(root, STATE), { recursive: true });
    await writeFile(resolve(root, STATE, "trial.json"), "{");
    const { text } = await edit();
    expect(text).toContain("Split CLI modules by responsibility.");
    expect(text).not.toContain("lervo knowledge duties");
  });
});

describe("the request beside an answer", () => {
  const entry = { kind: "rule", id: pathRule, title: "T", contentHash: "sha256:1" } as const;
  const ask = (root: string, room: number) =>
    dutyCheckAfterAnswer(
      {
        event: "PreToolUse",
        providerSessionId: SESSION,
        workingDirectory: root,
        transcriptPath: "/t.jsonl",
        toolName: "Edit",
        toolInput: {},
        toolUseId: "toolu_1",
      },
      "claude",
      {
        answer: { decision: "context", text: "rule text", given: entry },
        session: { evidenceRoot: root, agent: { agentId: AGENT, workspaceId: null } as never },
        now: new Date(),
        room: async () => room,
      },
    );

  it("goes out only when the whole of it fits", async () => {
    const { root, read } = await agentSession();
    const { length } = dutyCheckRequest(entry);
    expect(await ask(root, length - 1)).toBeNull();
    expect((await read()).turns).toMatchObject([{ places: [], noRoom: 1 }]);
    expect(await ask(root, length)).toBe(dutyCheckRequest(entry));
  });

  it("stays out when another process holds the record", async () => {
    const { root, read } = await agentSession();
    await withSqliteFileLock(
      resolve(root, `${STATE}.lock`),
      async () => expect(await ask(root, 10_000)).toBeNull(),
      { waitMs: 1_000 },
    );
    expect((await read()).turns).toEqual([]);
  });

  it.each(["ask", "control"] as const)(
    "takes the place back in the %s arm when its record ends past the budget",
    async (arm) => {
      budget.addedMs = 0;
      const { root, read } = await agentSession({ arm });
      const { updateTurn } = dutyCheckStore;
      let placed = -1;
      const slow = vi.spyOn(dutyCheckStore, "updateTurn").mockImplementationOnce((async (
        ...args: Parameters<typeof updateTurn>
      ) => {
        const result = await updateTurn(...args);
        placed = (await read()).turns[0]!.places.length;
        await new Promise((resume) => setTimeout(resume, PAST_BUDGET_MS));
        return result;
      }) as typeof updateTurn);
      try {
        expect(await ask(root, 10_000)).toBeNull();
        await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(2), { timeout: 5_000 });
        await slow.mock.results[1]!.value;
      } finally {
        slow.mockRestore();
      }
      expect(placed).toBe(1);
      expect((await read()).turns).toMatchObject([{ arm, places: [] }]);
    },
  );
});

describe("lervo knowledge duties <entry-id> (ADR-0974)", () => {
  /** Runs the command as the agent's own session does, or as a person. */
  async function duties(root: string, args: string[], text: string, asAgent = true) {
    if (asAgent) process.env.CLAUDE_CODE_SESSION_ID = SESSION;
    const output = io(root, text);
    const code = await runKnowledgeDuties(args, output.value);
    delete process.env.CLAUDE_CODE_SESSION_ID;
    return { code, out: output.stdout.join(""), err: output.stderr.join("") };
  }

  it("keeps the first duties the asked agent writes", async () => {
    const { root, edit, read } = await agentSession();
    await edit();
    expect(await duties(root, [pathRule], "split: applies\n")).toMatchObject({
      code: 0,
      out: `Recorded the duties of ${pathRule}.\n`,
    });
    expect((await duties(root, [pathRule], "again")).out).toContain("first record of them stays");
    expect((await read()).turns[0]!.places[0]!.duties).toMatchObject({ text: "split: applies" });
  });

  it.each<[string, Setting, string, boolean, string]>([
    ["no trial runs", { trial: null }, pathRule, true, "no duty check trial"],
    ["the turn is a control", { arm: "control" }, pathRule, true, "was not asked"],
    ["the text was not asked about", {}, required, true, "was not asked"],
    ["no turn is open", { arm: null }, pathRule, true, "cannot name this session's turn"],
    ["a person runs it", {}, pathRule, false, "cannot name the session"],
  ])("lets the next step run and says why when %s", async (_name, setting, id, asAgent, why) => {
    const { root, edit, read } = await agentSession(setting);
    await edit();
    const { code, out } = await duties(root, [id], "x", asAgent);
    expect(code).toBe(0);
    expect(out).toContain(why);
    const kept = (await read()).turns.flatMap(({ places }) => places.map((place) => place.duties));
    expect(kept.filter((value) => value !== null)).toEqual([]);
  });

  it("keeps nothing once the trial ended, though the turn was asked", async () => {
    const { root, edit, read } = await agentSession();
    await edit();
    const trial = (await dutyCheckStore.readTrial(root))!;
    await dutyCheckStore.writeTrial(root, { ...trial, endsAt: new Date().toISOString() });
    const { code, out } = await duties(root, [pathRule], "x");
    expect(code).toBe(0);
    expect(out).toContain("no duty check trial");
    expect((await read()).turns[0]!.places[0]!.duties).toBeNull();
  });

  it.each([
    [[], "x"],
    [[pathRule, commitRule], "x"],
    [[pathRule], " \n"],
  ])("fails for %j with %j", async (args, text) => {
    const { root } = await agentSession();
    expect((await duties(root, args, text)).code).toBe(1);
  });

  it("starts a trial, and counts each arm", async () => {
    const { root, edit } = await agentSession({ trial: null });
    const run = async (...args: string[]) => (await duties(root, args, "", false)).out;
    expect(await run("report")).toContain("No duty check trial was started here.");
    expect(await run("start", "--days", "3")).toMatch(/^Duty check trial dct_\w+ runs until /u);
    await edit();
    const report = JSON.parse(await run("report", "--json"));
    const arms = [report.arms.ask, report.arms.control];
    expect(arms.map(({ places }) => places).sort()).toEqual([0, 1]);
    expect(report).toMatchObject({ outside: { unnamedTurn: 0 }, unreadableFiles: 0 });
    expect(await run("report")).toContain("is not judged here");
    expect(await run("stop")).toContain("ended at");
  });
});
