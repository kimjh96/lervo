// The loop check replayed over what Lervo recorded (ADR-0697): the working exchanges it stopped on
// 2026-12-02, which must go on, and the loops it must still stop.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { ClaudeHostedStreamDecoder } from "@lervo/adapter-claude";
import { describe, expect, it } from "vitest";

import type { ProgressEvidence } from "../src/room-progress-evidence.js";
import { RoomRouter, type RoomContext } from "../src/room-router.js";
import {
  applyRoutingChange,
  EMPTY_ROUTING_STATE,
  type RoutingState,
} from "../src/room-routing-state.js";
import { RoomRoutingStore } from "../src/room-routing-store.js";
import {
  NOTHING_LEFT_2026_12_02,
  type ReplayName as Name,
  STOPS_2026_12_02,
  type StopTurn,
} from "./room-exchange-stops-fixture.js";

const ROLES = {
  yuna: "Product Owner",
  sena: "Release and Host Operations",
  haru: "Core Engineer",
  noel: "Core Engineer",
  orin: "Adversarial Reviewer",
  bora: "Adversarial Reviewer",
  juno: "Core Engineer",
  eren: "ADE Engineer",
  mira: "Experience Designer",
} as const satisfies Record<Name, string>;
const NAMES = Object.keys(ROLES) as Name[];
const id = (name: Name) => `agt_${name}`;
const display = (name: Name) => name[0]!.toUpperCase() + name.slice(1);
const team = NAMES.map((name) => ({
  agentId: id(name),
  displayName: display(name),
  roleName: ROLES[name],
}));

/** One turn: when it ended (UTC), who spoke, who it reached, and what it ran, in short form. */
interface Turn {
  readonly at: string;
  readonly by: Name;
  readonly to: readonly Name[];
  readonly text?: string;
  readonly ran?: readonly string[];
}

/** A recorded call in short form ("comment 921", "look 3") as the tool call it stands for. */
function call(ran: string): { name: string; input: Record<string, string> } {
  const [kind, ...rest] = ran.split(" ");
  const what = rest.join(" ");
  const shell = (command: string) => ({ name: "Bash", input: { command } });
  switch (kind) {
    case "edit":
      return {
        name: "Edit",
        input: { file_path: `src/${what}.ts`, old_string: "a", new_string: "b" },
      };
    case "look":
      return shell(`cat notes/${what}.md`);
    case "commit":
      return shell("git commit -q -m 'fix: work'");
    case "forge":
      return shell(`gh ${what}`);
    case "comment":
      // The forge call sits past a long heredoc, as a third of the recorded ones do.
      return shell(
        `cat > /tmp/note.md <<'EOF'\n${"What was found. ".repeat(40)}\nEOF\ngh pr comment ${what} --body-file /tmp/note.md`,
      );
    default:
      return shell(ran);
  }
}

/** The turn's decoded output, made by the provider's own decoder from the calls it ran. */
function output(turn: Turn): HostedDecodedEvent[] {
  const decoder = new ClaudeHostedStreamDecoder();
  const line = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value)}\n`);
  const message = (content: unknown[], type = "assistant") => line({ type, message: { content } });
  const calls = (turn.ran ?? []).flatMap((ran, index) => [
    message([{ type: "tool_use", id: `toolu_${index}`, ...call(ran) }]),
    message([{ type: "tool_result", tool_use_id: `toolu_${index}`, content: "ok" }], "user"),
  ]);
  const text = turn.text ?? `${turn.to.map((name) => `@${display(name)}`).join(" ")} what I found.`;
  return [
    ...calls.flatMap((chunk) => [...decoder.output(chunk)]),
    { kind: "item", content: { kind: "agent_message", text }, createdAtMs: 1 },
    { kind: "status", event: "turn_finished" },
  ];
}

/** Today's evidence sources, which saw nothing in any of these exchanges. */
const noEvidence: ProgressEvidence = () =>
  Promise.resolve({ agents: new Map(), planItems: new Map(), unread: [] });

/**
 * Replays `turns` in order until a stop, and answers the recorded time of the turn it came at, or
 * null. Every turn before it reaches exactly the agents its record says it reached.
 */
async function replay(turns: readonly Turn[]) {
  let kept: RoutingState = EMPTY_ROUTING_STATE;
  const clock = { now: 0 };
  const routing = new RoomRoutingStore(() => clock.now, {
    update: (changes) => Promise.resolve((kept = changes.reduce(applyRoutingChange, kept))),
  });
  let next = 0;
  const room = new RoomRouter(
    () => clock.now,
    () => `dlv_${++next}`,
    () => undefined,
    () => undefined,
    routing,
    { evidence: noEvidence },
  );
  const context = (name: Name): RoomContext => ({
    workspaceId: "wsp_1",
    projectId: "prj_1",
    repositoryRoot: "/repo",
    provider: "claude",
    agentId: id(name),
    leadAgentId: id("yuna"),
    team,
    sessions: new Map(NAMES.map((other) => [id(other), `s-${other}`])),
  });
  for (const name of NAMES) room.know(`s-${name}`, context(name));
  let anyHeld = false;
  for (const turn of turns) {
    clock.now = Date.parse(`2026-12-02T${turn.at}Z`);
    room.sent(`s-${turn.by}`, undefined, []);
    const routed = room.observe(`s-${turn.by}`, output(turn));
    const later = await Promise.all(routed.later);
    const events = [...routed.events, ...later.flatMap((item) => item.events)];
    const deliveries = [...routed.deliveries, ...later.flatMap((item) => item.deliveries)];
    const stopped = events.some(
      (event) =>
        event.kind === "item" &&
        event.content.kind === "lervo_notice" &&
        event.content.code === "room_paused",
    );
    if (stopped) return turn.at;
    // The window of 48 may hold a message of a long run, whose answer then waits too.
    const held = events.filter(
      (event) =>
        event.kind === "item" &&
        event.content.kind === "lervo_notice" &&
        event.content.code === "room_exchange_held",
    ).length;
    anyHeld ||= held > 0;
    if (!anyHeld)
      expect(deliveries.map((item) => item.agentId).sort(), `${turn.at} ${turn.by}`).toEqual(
        turn.to.map(id).sort(),
      );
    // The record already names every agent a turn reached, so no answer is owed on top of it.
    for (const to of turn.to) routing.settle("wsp_1", id(to), id(turn.by));
  }
  return null;
}

const turnOf = ([at, by, to, ran]: StopTurn): Turn => ({ at, by, to, ran });

/** `count` turns, each agent of `names` in turn writing to the next, one every `seconds`. */
function ring(names: readonly Name[], count: number, said: string, ran: string[], seconds = 20) {
  return Array.from({ length: count }, (_, index): Turn => {
    const to = names[(index + 1) % names.length]!;
    const at = new Date(Date.parse("2026-12-02T01:00:00Z") + index * seconds * 1000);
    return {
      at: at.toISOString().slice(11, 19),
      by: names[index % names.length]!,
      to: [to],
      text: `@${display(to)} ${said}`,
      ran,
    };
  });
}

/** The one stop of another conversation. */
const ELSEWHERE = new Set(["08:21:48"]);

describe("the working exchanges the loop check stopped on 2026-12-02", () => {
  it("goes on through all of them in one run", async () => {
    const run = STOPS_2026_12_02.filter((stop) => !ELSEWHERE.has(stop.stoppedAt));
    expect(await replay(run.flatMap((stop) => stop.turns.map(turnOf)))).toBeNull();
  });

  it.each(STOPS_2026_12_02.map((stop) => [stop.stoppedAt, stop] as const))(
    "goes on (stopped at %sZ)",
    async (_at, stop) => {
      expect(await replay(stop.turns.map(turnOf))).toBeNull();
    },
  );

  it("lets one agent ask eight and hear each of them twice", async () => {
    const others = NAMES.filter((name) => name !== "yuna");
    const asked: Turn = { at: "03:00:00", by: "yuna", to: others };
    const answered = others.map((by, index): Turn => ({
      at: `03:01:${10 + index}`,
      by,
      to: ["yuna"],
    }));
    const again = others.map((by, index): Turn => ({
      at: `03:02:${10 + index}`,
      by,
      to: ["yuna"],
    }));
    expect(await replay([asked, ...answered, ...again])).toBeNull();
  });

  it("lets one agent ask three others in turn, each answering once", async () => {
    const turns = (["noel", "orin", "haru"] as const).flatMap((name, index): Turn[] => [
      { at: `04:0${index}:10`, by: "yuna", to: [name] },
      { at: `04:0${index}:20`, by: name, to: ["yuna"] },
    ]);
    expect(await replay(turns)).toBeNull();
  });

  it("lets five agents answer once or twice each", async () => {
    const said: readonly (readonly [Name, readonly Name[]])[] = [
      ["yuna", ["noel", "orin"]],
      ["noel", ["yuna"]],
      ["orin", ["yuna"]],
      ["yuna", ["haru", "bora"]],
      ["haru", ["yuna"]],
      ["bora", ["yuna"]],
    ];
    const turns = said.map(([by, to], index): Turn => ({ at: `02:00:${10 + index}`, by, to }));
    expect(await replay(turns)).toBeNull();
  });
});

describe("ways an exchange can look busy, which the check must still stop", () => {
  const every = (ran: string[], seconds = 20, count = 14) =>
    replay(ring(["noel", "orin"], count, "noted.", ran, seconds));

  it("stops a comment on one pull request every turn, at two minutes a turn", async () => {
    expect(await every(["comment 928"], 120)).not.toBeNull();
  });

  it("stops two agents that also mention a third, which works", async () => {
    const noted = ring(["noel", "orin"], 14, "noted. @Yuna too.", []);
    const turns = noted.flatMap((turn, index): Turn[] => [
      { ...turn, to: [...turn.to, "yuna"] },
      { at: turn.at, by: "yuna", to: ["sena"], ran: [`comment ${index + 1}`] },
    ]);
    expect(await replay(turns)).not.toBeNull();
  });

  it("stops a push with nothing to push every turn", async () => {
    expect(await every(["git push origin HEAD", "comment 928"])).not.toBeNull();
  });

  it("stops a new plan item every turn", async () => {
    expect(await every(["lervo plan add --kind finding --title later"])).not.toBeNull();
  });

  it("stops a command that talks or that cannot have changed anything", async () => {
    expect(await every(["lervo workspace send --workspace wsp_2 --json"])).not.toBeNull();
    expect(await every(["lervo upgrade --apply --help"])).not.toBeNull();
    expect(await every(["echo 'gh pr comment 928 --body done'"])).not.toBeNull();
  });

  it("stops a new look every turn", async () => {
    const turns = ring(["noel", "orin"], 26, "noted.", []);
    const looked = turns.map((turn, index): Turn => ({ ...turn, ran: [`look ${index}`] }));
    expect(await replay(looked)).not.toBeNull();
  });
});

describe("the loops the check must still stop", () => {
  const question = "which of the two should merge first, #904 or #905?";

  it("stops three agents that only tell each other that nothing is left (00:11Z to 00:13Z)", async () => {
    expect(await replay(NOTHING_LEFT_2026_12_02.map(turnOf))).toBe("00:12:30");
  });

  it("stops three agents that only acknowledge one another in turn", async () => {
    expect(await replay(ring(["yuna", "noel", "orin"], 9, "acknowledged.", []))).not.toBeNull();
  });

  it("stops two agents that repeat the same question, however slowly", async () => {
    expect(await replay(ring(["noel", "orin"], 10, question, []))).not.toBeNull();
    expect(await replay(ring(["noel", "orin"], 10, question, [], 240))).not.toBeNull();
  });

  it("stops agents that look at the same thing again, or only keep their own bookkeeping", async () => {
    const reads = ["look 1", "look 2"];
    const bookkeeping = ["lervo workstream update --actor agent --apply-now --patch '{}'"];
    expect(await replay(ring(["noel", "orin"], 10, "noted.", reads))).not.toBeNull();
    expect(await replay(ring(["noel", "orin"], 10, "noted.", bookkeeping))).not.toBeNull();
  });

  it("stops agents that answer each other with a comment on one pull request every turn", async () => {
    const comments = ["comment 928"];
    expect(await replay(ring(["noel", "orin"], 14, "commented.", comments))).not.toBeNull();
  });
});
