// ADR-0852, section 3: a turn whose agent, or whose agent's instructions, could not be read is left
// unchecked with its reason, through the ports a `Stop` uses: the host's launch records, the
// project's agent registry, default instructions, and roles.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { AGENT_DEFAULTS_PATH, registerAgent } from "@lervo/agent-workforce";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import type { OwnerRuleTurnAsk } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { hostedLaunchRecordsPath } from "../src/hosted-launch-place.js";
import { turnJudgmentAtReenteredStop } from "../src/turn-judgment-after-hold.js";
import { defaultTurnJudgmentStopPorts } from "../src/turn-judgment-ports.js";
import { turnJudgmentAtStop } from "../src/turn-judgment-stop.js";
import { TURN_JUDGMENT_HANDLER_LIMIT_MS } from "../src/turn-judgment-time.js";

import { assistant, record, removeRoots, RULE, setUp } from "./turn-judgment-fixture.js";

const configured = process.env.LERVO_USER_STATE_DIRECTORY;
const roots: string[] = [];
let launches = "";
let project = "";
let agentId = "";
const HABIT = "Never leave a TODO marker.";
const CONVERSATION = `wsp_${"1".repeat(24)}`;

async function directory(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-agent-unreadable-"));
  roots.push(root);
  return root;
}
beforeEach(async () => {
  process.env.LERVO_USER_STATE_DIRECTORY = await directory();
  launches = hostedLaunchRecordsPath(process.env);
  await mkdir(dirname(launches), { recursive: true });
  project = await directory();
  await applyInitPlan(
    await createInitPlan({
      root: project,
      projectId: "prj_agent_unreadable",
      now: new Date("2026-12-25T00:00:00.000Z"),
    }),
  );
  await writeFile(
    resolve(project, AGENT_DEFAULTS_PATH),
    JSON.stringify({ schemaVersion: 1, instructions: [{ kind: "habit", text: HABIT }] }),
  );
  ({ agentId } = await registerAgent({ repositoryRoot: project, roleId: "developer" }));
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await removeRoots();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const launched = (own: object) =>
  writeFile(
    launches,
    JSON.stringify({
      schemaVersion: 1,
      records: [
        {
          schemaVersion: 1,
          workspaceId: CONVERSATION,
          sessionId: "session-1",
          provider: "claude",
          projectId: "prj_agent_unreadable",
          branch: "main",
          preparedAt: "2026-12-25T00:00:00.000Z",
          conversationMode: "native",
          ...own,
        },
      ],
    }),
    { mode: 0o600 },
  );
/** Launch records that cannot say whose session this is. */
const UNREADABLE: [string, () => Promise<void>][] = [
  ["the launch records do not parse", () => writeFile(launches, "{ broken", { mode: 0o600 })],
  ["the session's own record is malformed", () => launched({ agentId: 7 })],
];
const command = (id: string, text: string) =>
  JSON.stringify({
    type: "assistant",
    message: {
      id,
      model: "m",
      content: [{ type: "tool_use", id: `t-${id}`, name: "Bash", input: { command: text } }],
    },
  });

interface Judged {
  untrustedRules: { position: number; text: string }[];
  untrustedTurn: { actions: { position: number; text: string }[] };
}

/** One `Stop` with the real agent and instruction ports; an action with a TODO breaks HABIT. */
async function stop(lines: string[], elapsedMs?: number) {
  const given: string[][] = [];
  const ask: OwnerRuleTurnAsk = async ({ stage, request }) => {
    if (stage === "check")
      return { status: "answered", value: { schemaVersion: 1, verdict: "violation" } };
    const { untrustedRules, untrustedTurn } = request as unknown as Judged;
    given.push(untrustedRules.map((rule) => rule.text));
    const broken = untrustedTurn.actions.filter((action) => action.text.includes("TODO"));
    const own = untrustedRules.find((rule) => rule.text.includes(HABIT));
    const violated = own !== undefined && broken.length > 0 ? own : null;
    return {
      status: "answered",
      value: {
        schemaVersion: 1,
        kept: untrustedRules.filter((rule) => rule !== violated).map((rule) => rule.position),
        notJudgeable: [],
        violated:
          violated === null
            ? []
            : [
                {
                  rule: violated.position,
                  violations: broken.map(({ position }) => ({
                    kind: "action",
                    index: position,
                    quote: "TODO",
                  })),
                },
              ],
      },
    };
  };
  const set = await setUp({ lines, ask, ...(elapsedMs === undefined ? {} : { elapsedMs }) });
  const { agent, instructions } = defaultTurnJudgmentStopPorts;
  return {
    ...set,
    given,
    ports: { ...set.ports, agent, instructions },
    input: { ...set.input, executionRoot: project },
  };
}
const HELD = [command("a1", "echo TODO > notes.md"), assistant("m1", "적었어요.")];

describe("a turn whose agent could not be read", () => {
  it("is told from a session of no agent, which is judged by the owner rules alone", async () => {
    const none = await stop([assistant("m1", "확인했어요.")]);
    await turnJudgmentAtStop(none.input, none.ports);
    expect(none.given).toEqual([[RULE.text]]);
    expect((await record(none.root))[0]).toMatchObject({ status: "judged", agentId: null });

    await launched({ agentId });
    const own = await stop([assistant("m1", "확인했어요.")]);
    await turnJudgmentAtStop(own.input, own.ports);
    expect(own.given[0]!.join("\n")).toContain(HABIT);
    expect((await record(own.root))[0]).toMatchObject({ status: "judged", agentId });
  });

  it.each(UNREADABLE)("is left unchecked with no call when %s", async (_name, breakRecords) => {
    await breakRecords();
    // With too little time left as well, the entry still says its agent is unread, so nothing
    // judges it later as a turn of no agent.
    for (const elapsedMs of [undefined, TURN_JUDGMENT_HANDLER_LIMIT_MS]) {
      const { root, input, ports, given } = await stop(HELD, elapsedMs);
      expect(await turnJudgmentAtStop(input, ports)).toBeNull();
      expect(given).toEqual([]);
      expect((await record(root))[0]).toMatchObject({
        status: "unchecked",
        reason: "agent_unreadable",
        agentId: null,
      });
    }
  });

  it("is left unchecked when the read itself fails", async () => {
    const { root, input, ports, given } = await stop(HELD);
    const agent = async () => {
      throw new Error("EMFILE");
    };
    expect(await turnJudgmentAtStop(input, { ...ports, agent })).toBeNull();
    expect(given).toEqual([]);
    expect((await record(root))[0]).toMatchObject({ reason: "agent_unreadable" });
  });

  it.each(UNREADABLE)(
    "is judged after its hold as the agent's its first Stop read, when by then %s",
    async (_name, breakRecords) => {
      await launched({ agentId });
      const { root, input, ports, given, transcript, closeMarker } = await stop([...HELD]);
      expect(await turnJudgmentAtStop(input, ports)).toContain(HABIT);
      closeMarker();
      await breakRecords();
      transcript.lines.push(command("a2", "echo TODO >> notes.md"), assistant("m2", "했어요."));
      await turnJudgmentAtReenteredStop(input, ports);
      expect(given).toHaveLength(2);
      expect(given[1]!.join("\n")).toContain(HABIT);
      const [entry] = await record(root);
      expect(entry).toMatchObject({ agentId, afterHold: { violations: [{ quote: "TODO" }] } });
    },
  );

  it("stays unchecked at a second Stop that cannot read it either, and is judged once one can", async () => {
    await UNREADABLE[0]![1]();
    for (const elapsedMs of [undefined, TURN_JUDGMENT_HANDLER_LIMIT_MS]) {
      const { root, input, ports, given } = await stop([...HELD], elapsedMs);
      await turnJudgmentAtStop(input, ports);
      // The marker is still open, so the second `Stop` finds the turn's own unchecked entry.
      await turnJudgmentAtReenteredStop(input, ports);
      expect(given).toEqual([]);
      expect((await record(root))[0]).toMatchObject({
        status: "unchecked",
        reason: "agent_unreadable",
        afterHold: { status: "unchecked", reason: "agent_unreadable" },
      });
    }

    const later = await stop([...HELD]);
    await turnJudgmentAtStop(later.input, later.ports);
    await launched({ agentId });
    await turnJudgmentAtReenteredStop(later.input, later.ports);
    expect(later.given[0]!.join("\n")).toContain(HABIT);
    const [entry] = await record(later.root);
    expect(entry).toMatchObject({
      status: "judged",
      agentId,
      session: { id: "session-1", conversationId: CONVERSATION },
      violations: [{ quote: "TODO" }],
    });
    expect(entry).not.toHaveProperty("reason");
  });
});

describe("a turn whose agent's instructions could not all be read", () => {
  const defaults = () => resolve(project, AGENT_DEFAULTS_PATH);
  it.each<[string, () => Promise<unknown>]>([
    ["is cut short", () => writeFile(defaults(), '{"schemaVersion":1,"instructions":[{"kind"')],
    ["is no file", () => rm(defaults()).then(() => mkdir(defaults()))],
  ])("is left unchecked when the default instruction file %s", async (_name, breakDefaults) => {
    await launched({ agentId });
    await breakDefaults();
    const { root, input, ports, given } = await stop(HELD);
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    expect(given).toEqual([]);
    expect((await record(root))[0]).toMatchObject({
      status: "unchecked",
      reason: "rules_unreadable",
      agentId,
    });
  });
});
