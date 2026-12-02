// The loop check replayed over what Lervo recorded (ADR-0697): the two working exchanges it stopped
// on 2026-12-02, which must go on, and the loops it must still stop. Each turn keeps who spoke, who
// it reached, when it ended, and the commands it ran; the words are shortened.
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

const ROLES = {
  yuna: "Product Owner",
  sena: "Release and Host Operations",
  haru: "Core Engineer",
  noel: "Core Engineer",
  juno: "Core Engineer",
  orin: "Adversarial Reviewer",
  bora: "Adversarial Reviewer",
} as const;
type Name = keyof typeof ROLES;
const NAMES = Object.keys(ROLES) as Name[];
const id = (name: Name) => `agt_${name}`;
const display = (name: Name) => name[0]!.toUpperCase() + name.slice(1);
const team = NAMES.map((name) => ({
  agentId: id(name),
  displayName: display(name),
  roleName: ROLES[name],
}));

/** One recorded turn: when it ended (UTC), who it reached, and what it ran. */
interface Turn {
  readonly at: string;
  readonly by: Name;
  readonly to: readonly Name[];
  readonly text: string;
  readonly ran?: readonly string[];
}

/** The turn's decoded output, made by the provider's own decoder from the calls it ran. */
function output(turn: Turn): HostedDecodedEvent[] {
  const decoder = new ClaudeHostedStreamDecoder();
  const line = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value)}\n`);
  const message = (content: unknown[], type = "assistant") => line({ type, message: { content } });
  const calls = (turn.ran ?? []).flatMap((command, index) => [
    message([{ type: "tool_use", id: `toolu_${index}`, name: "Bash", input: { command } }]),
    message([{ type: "tool_result", tool_use_id: `toolu_${index}`, content: "ok" }], "user"),
  ]);
  return [
    ...calls.flatMap((chunk) => [...decoder.output(chunk)]),
    { kind: "item", content: { kind: "agent_message", text: turn.text }, createdAtMs: 1 },
    { kind: "status", event: "turn_finished" },
  ];
}

/** Today's evidence sources, which saw nothing in any of these exchanges. */
const noEvidence: ProgressEvidence = () =>
  Promise.resolve({ agents: new Map(), planItems: new Map(), unread: [] });

/**
 * Replays `turns` in order until a stop, and answers the recorded time of the turn it came at.
 * With `owed`, who owes whom an answer when the replay begins, every turn before the stop must
 * reach exactly the agents its record says; without it, at least those.
 */
async function replay(turns: readonly Turn[], owed?: readonly (readonly [Name, Name])[]) {
  let kept: RoutingState = EMPTY_ROUTING_STATE;
  const clock = { now: 0 };
  const routing = new RoomRoutingStore(() => clock.now, {
    update: (changes) => Promise.resolve((kept = changes.reduce(applyRoutingChange, kept))),
  });
  for (const [by, to] of owed ?? []) routing.owe("wsp_1", id(by), id(to));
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
    const reached = deliveries.map((item) => item.agentId).sort();
    const recorded = turn.to.map(id).sort();
    expect(reached, `${turn.at} ${turn.by}`).toEqual(
      owed === undefined ? expect.arrayContaining(recorded) : recorded,
    );
  }
  return null;
}

/** The stop Lervo made at 07:52:01Z: one release, with ten minutes of work before the last turn. */
const RELEASE: readonly Turn[] = [
  {
    at: "07:40:21",
    by: "yuna",
    to: ["sena"],
    text: "Asked the owner to restart for #921.",
    ran: ["lervo workstream update --actor agent --provider claude --apply-now --patch '{}'"],
  },
  {
    at: "07:40:52",
    by: "sena",
    to: ["yuna"],
    text: "@Yuna the core moved to 0.80.0 by itself; is the restart still needed?",
    ran: [
      "lervo repository holds",
      "lervo upgrade --json",
      // The forge call sits past a long heredoc, as a third of the recorded ones do.
      `cat > /tmp/note.md <<'EOF'\n${"Two findings after the install. ".repeat(30)}\nEOF\ngh pr comment 921 --body-file /tmp/note.md`,
    ],
  },
  {
    at: "07:41:04",
    by: "sena",
    to: ["haru"],
    text: "@Haru a batch names its conversation by ID; is that right?",
  },
  {
    at: "07:41:23",
    by: "yuna",
    to: ["sena"],
    text: "No restart is needed; the conditions are on #921.",
    ran: ["ps -axo pid,command | grep lervo", "gh pr comment 921 --body-file /tmp/conditions.md"],
  },
  {
    at: "07:41:37",
    by: "haru",
    to: ["sena"],
    text: "It is a bug; recorded, and reported on #734.",
    ran: [
      "git log --oneline -1 origin/main",
      "lervo plan add --kind finding --title 'A waited batch names its conversation by ID'\ngh issue comment 734 --body 'First real batched turn'",
    ],
  },
  {
    at: "07:52:01",
    by: "sena",
    to: ["yuna"],
    text: "@Yuna axli is at format 21; one condition is unchecked, so lervo waits (#921).",
    ran: [
      "gh pr comment 921 --body-file /tmp/h.md; lervo upgrade --root ~/axli --apply --json",
      "~/backup.sh before-raise-axli axli",
      "lervo repository release --root ~/axli; lervo upgrade --root ~/axli --apply --json",
      "gh pr comment 921 --body-file /tmp/i.md",
    ],
  },
];

/** The stop Lervo made at 07:57:27Z: two pairs that never wrote to each other, taken for one. */
const TWO_PAIRS: readonly Turn[] = [
  {
    at: "07:52:37",
    by: "yuna",
    to: ["sena"],
    text: "@Sena test a copy first; the decision is on #921.",
    ran: ["gh pr comment 921 --body-file /tmp/decision.md"],
  },
  { at: "07:52:42", by: "yuna", to: ["sena"], text: "@Sena decided above: lervo is not raised." },
  {
    at: "07:57:05",
    by: "orin",
    to: ["haru", "noel"],
    text: "@Noel @Haru the release is out, and its install check ran for real.",
    ran: ["gh pr checks 921", "gh run list --commit abc --limit 20 --json workflowName"],
  },
  {
    at: "07:57:22",
    by: "haru",
    to: ["orin"],
    text: "My three pull requests have no new commits.",
    ran: ["git fetch -q origin main", "gh pr view 953 --json mergeable"],
  },
  {
    at: "07:57:27",
    by: "orin",
    to: ["haru"],
    text: "@Haru start pli_e5596b37 after #953 merges, and test two things.",
  },
];

/** The stop Lervo made at 08:02:04Z: four turns, two of them sent to several agents. */
const FOUR_TURNS: readonly Turn[] = [
  { at: "08:00:00", by: "yuna", to: ["juno", "sena"], text: "@Sena @Juno start from #958." },
  {
    at: "08:01:19",
    by: "juno",
    to: ["bora", "sena", "yuna"],
    text: "@Bora @Yuna @Sena the order is set.",
  },
  { at: "08:01:25", by: "sena", to: ["yuna"], text: "@Yuna waiting for #958." },
  { at: "08:02:04", by: "bora", to: ["juno", "yuna"], text: "@Juno @Yuna reviewed." },
];

/** The stop Lervo made at 08:05:37Z: five turns of four agents. */
const FIVE_TURNS: readonly Turn[] = [
  { at: "08:05:04", by: "noel", to: ["bora", "orin", "yuna"], text: "@Bora @Orin @Yuna rebased." },
  { at: "08:05:14", by: "orin", to: ["sena"], text: "@Sena which run is current?" },
  { at: "08:05:26", by: "sena", to: ["orin"], text: "@Orin the second one." },
  { at: "08:05:34", by: "bora", to: ["noel"], text: "@Noel read it." },
  { at: "08:05:37", by: "orin", to: ["sena"], text: "@Sena then I review that one." },
];

/** 00:11:42Z to 00:13:26Z: three agents told each other that nothing was left to do. */
const NOTHING_LEFT: readonly Turn[] = (
  [
    ["00:11:42", "orin", "haru"],
    ["00:11:47", "orin", "haru"],
    ["00:12:04", "bora", "haru"],
    ["00:12:07", "haru", "orin"],
    ["00:12:26", "bora", "haru"],
    ["00:12:30", "haru", "bora"],
    ["00:12:36", "bora", "haru"],
    ["00:12:47", "haru", "orin"],
    ["00:12:52", "orin", "haru"],
    ["00:13:26", "orin", "haru"],
  ] as const
).map(([at, by, to]) => ({
  at,
  by,
  to: [to],
  text: `@${display(to)} confirmed; nothing is left for me on #928.`,
}));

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

describe("the working exchanges the loop check stopped on 2026-12-02", () => {
  it("lets the release go on (stopped at 07:52:01Z)", async () => {
    expect(await replay(RELEASE, [["yuna", "sena"]])).toBeNull();
  });

  it("keeps two pairs apart (stopped at 07:57:27Z)", async () => {
    expect(await replay(TWO_PAIRS, [])).toBeNull();
  });
});

describe("the messages to several agents the loop check counted as several", () => {
  it("counts a turn once, however many agents it reaches (stopped at 08:02:04Z)", async () => {
    expect(await replay(FOUR_TURNS)).toBeNull();
  });

  it("lets four agents who answer once or twice go on (stopped at 08:05:37Z)", async () => {
    expect(await replay(FIVE_TURNS)).toBeNull();
  });

  it("lets five agents each answer once, then stops them once they only repeat", async () => {
    const five = ["yuna", "noel", "orin", "haru", "bora"] as const;
    expect(await replay(ring(five, 9, "noted.", []))).toBeNull();
    expect(await replay(ring(five, 10, "noted.", []))).not.toBeNull();
  });
});

describe("the loops the check must still stop", () => {
  const question = "which of the two should merge first, #904 or #905?";

  it("stops three agents that only tell each other that nothing is left", async () => {
    expect(await replay(NOTHING_LEFT)).not.toBeNull();
  });

  it("stops three agents that only acknowledge one another in turn", async () => {
    expect(await replay(ring(["yuna", "noel", "orin"], 8, "acknowledged.", []))).not.toBeNull();
  });

  it("stops two agents that repeat the same question, however slowly", async () => {
    expect(await replay(ring(["noel", "orin"], 10, question, []))).not.toBeNull();
    expect(await replay(ring(["noel", "orin"], 10, question, [], 240))).not.toBeNull();
  });

  it("stops agents that only read, or only keep their own bookkeeping", async () => {
    const reads = ["gh pr view 928 --json state", "git log --oneline -1"];
    const bookkeeping = ["lervo workstream update --actor agent --apply-now --patch '{}'"];
    expect(await replay(ring(["noel", "orin"], 10, "noted.", reads))).not.toBeNull();
    expect(await replay(ring(["noel", "orin"], 10, "noted.", bookkeeping))).not.toBeNull();
  });

  it("leaves a loop slower than the streak's 20 minutes to the depth bound", async () => {
    expect(await replay(ring(["noel", "orin"], 10, question, [], 300))).toBeNull();
  });

  it("stops two idle agents in a conversation where a third one works every turn", async () => {
    const chatter = ring(["noel", "orin"], 12, "noted.", []);
    const worker = ring(["sena", "haru"], 12, "done.", []).map((turn, index): Turn => {
      const at = new Date(Date.parse(`2026-12-02T${turn.at}Z`) + 5_000).toISOString().slice(11, 19);
      return { ...turn, at, ran: [`gh pr comment ${900 + index} --body 'A new finding.'`] };
    });
    const mixed = [...chatter, ...worker].sort((a, b) => a.at.localeCompare(b.at));
    expect(await replay(mixed)).not.toBeNull();
    expect(await replay(worker)).toBeNull();
  });

  it("stops an agent that worked once and then only talks", async () => {
    const [first, ...rest] = ring(["noel", "orin"], 14, "noted.", []);
    const worked = { ...first!, ran: ["gh pr comment 928 --body 'A finding.'"] };
    expect(await replay([worked, ...rest])).not.toBeNull();
  });

  it("stops agents that answer each other with a comment on one pull request every turn", async () => {
    const comments = ["gh pr comment 928 --body 'Acknowledged.'"];
    expect(await replay(ring(["noel", "orin"], 14, "commented.", comments))).not.toBeNull();
  });
});
