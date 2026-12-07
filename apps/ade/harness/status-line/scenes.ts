// The status line page's scenes (owner, 2026-12-06): the records before each scene and what changes
// at each time, from the mockup the owner confirmed (`~/.lervo/mockups/ade-status-line`). They are
// its everyday changes, the rapid changes it holds the line to, and three stretches of real agent
// work replayed with their own timing. `main.tsx` shows them on the virtual clock.
import { motion } from "@lervo/design-tokens";

import type { BackgroundLine } from "../../src/features/conversation/model/background-line";
import type { LinePause } from "../../src/features/conversation/model/line-content";
import type { LineAgent } from "../../src/features/conversation/model/working-line";
import replayPair from "./replay-pair.json";
import replaySolo from "./replay-solo.json";
import replayTeam from "./replay-team.json";

export const TEAM = ["Yuna", "Haru", "Eren", "Orin", "Sena", "Noel"] as const;
type Name = (typeof TEAM)[number];

/** What the line reads at one moment. */
export interface Records {
  readonly agents: readonly LineAgent[];
  readonly background: BackgroundLine | null;
  readonly pause: LinePause | null;
}

/** An agent at work, or waiting on the owner with `needs`. */
function at(name: Name, activity: string, more: { needs?: boolean; retrying?: boolean } = {}) {
  return {
    agentId: `agt_${name}`,
    name,
    lead: name === "Yuna",
    needsYou: more.needs === true,
    retrying: more.retrying === true,
    activity: more.needs === true ? "Needs you" : activity,
    startedAtMs: -120_000,
  } satisfies LineAgent;
}

/** Work left running after the turns of `names`, one command each. */
function left(...names: Name[]): BackgroundLine {
  return {
    agents: names.map((name) => ({
      agentId: `agt_${name}`,
      name,
      tasks: [
        { id: `task_${name}`, kind: "command", description: "pnpm test --watch", startedAtMs: -1 },
      ],
      unconfirmed: false,
    })),
  };
}

const r = (
  agents: LineAgent[],
  background: BackgroundLine | null = null,
  pause: LinePause | null = null,
): Records => ({ agents, background, pause });
export const none = r([]);

/** A scene: the records before, then what changes at each time, and how long to watch. */
export interface Scene {
  readonly width: number;
  readonly before: Records;
  readonly steps: readonly (readonly [atMs: number, records: Records])[];
  readonly watchMs: number;
  /** When every place must have stopped moving, in milliseconds after the first step. */
  readonly settlesBy?: number;
  /**
   * The record that makes the changing words cross on one clock. Until it lands, the scene's place
   * stands empty between the old words and the new, and the check expects that gap, so the check
   * changes when the record closes it.
   */
  readonly hollowUntil?: string;
  /**
   * The ring's tone beside each of the scene's sentences: the ring takes the tone of the words that
   * show, not of records whose words still wait (ADE motion, "Working status").
   */
  readonly tones?: Readonly<Record<string, "working" | "attention" | "background">>;
}

/**
 * A stretch of real agent work, from session transcripts with their own timing: each step the
 * records of every agent then at work.
 */
interface Replay {
  readonly before: readonly { name: string; activity: string }[];
  readonly steps: readonly (readonly [number, readonly { name: string; activity: string }[]])[];
}
/**
 * The record that makes the clauses' words cross on one clock, which every scene whose sentence or
 * a clause of it stands empty between old words and new names until it lands.
 */
const TWO_HALVES = "pli_e4f8928f";

// JSON reads each step as an array of either kind; the replays hold `[ms, agents]` pairs.
const replayed = (json: unknown): Scene => {
  const replay = json as Replay;
  const of = (agents: Replay["before"]) =>
    r(agents.map((agent) => at(agent.name as Name, agent.activity)));
  return {
    width: 640,
    before: of(replay.before),
    steps: replay.steps.map(([ms, agents]) => [ms, of(agents)] as const),
    watchMs: (replay.steps.at(-1)?.[0] ?? 0) + 1600,
  };
};

/** Rapid, overlapping change: what the owner holds the line to (2026-12-06). */
const STRESS: Record<string, Scene> = {
  // Five activities 50 ms apart, then one more after the line has settled.
  "burst-50": {
    width: 640,
    before: r([at("Yuna", "Thinking")]),
    steps: [
      [0, r([at("Yuna", "Read is running")])],
      [50, r([at("Yuna", "Bash is running")])],
      [100, r([at("Yuna", "Waiting")])],
      [150, r([at("Yuna", "Thinking")])],
      [200, r([at("Yuna", "Edit is running")])],
      [1100, r([at("Yuna", "Writing a reply")])],
    ],
    watchMs: 2200,
    hollowUntil: TWO_HALVES,
  },
  // Joins, a change, another join, and a leave, 60 ms apart.
  "burst-team": {
    width: 640,
    before: r([at("Yuna", "Writing a reply")]),
    steps: [
      [0, r([at("Yuna", "Writing a reply"), at("Haru", "Read is running")])],
      [60, r([at("Yuna", "Writing a reply"), at("Haru", "Bash is running")])],
      [
        120,
        r([at("Yuna", "Writing a reply"), at("Haru", "Bash is running"), at("Eren", "Thinking")]),
      ],
      [180, r([at("Yuna", "Writing a reply"), at("Eren", "Thinking")])],
      [240, r([at("Yuna", "Waiting"), at("Eren", "Thinking")])],
    ],
    watchMs: 1800,
    hollowUntil: TWO_HALVES,
  },
  // One leaves; another joins while the first is still leaving; the first comes back.
  "join-during-leave": {
    width: 640,
    before: r([
      at("Yuna", "Writing a reply"),
      at("Haru", "Read is running"),
      at("Eren", "Thinking"),
    ]),
    steps: [
      [0, r([at("Yuna", "Writing a reply"), at("Eren", "Thinking")])],
      [
        80,
        r([at("Yuna", "Writing a reply"), at("Eren", "Thinking"), at("Orin", "Bash is running")]),
      ],
      [
        140,
        r([
          at("Yuna", "Writing a reply"),
          at("Haru", "Read is running"),
          at("Eren", "Thinking"),
          at("Orin", "Bash is running"),
        ]),
      ],
    ],
    watchMs: 1800,
    hollowUntil: TWO_HALVES,
  },
  // A retry starts; someone needs the owner 70 ms later; the retry's count moves on mid-change.
  "needs-mid": {
    width: 640,
    before: r([at("Yuna", "Writing a reply"), at("Haru", "Read is running")]),
    steps: [
      [0, r([at("Yuna", "Writing a reply"), at("Haru", "Retrying (2/10)", { retrying: true })])],
      [
        70,
        r([
          at("Yuna", "Writing a reply"),
          at("Haru", "Retrying (2/10)", { retrying: true }),
          at("Orin", "", { needs: true }),
        ]),
      ],
      [
        150,
        r([
          at("Yuna", "Writing a reply"),
          at("Haru", "Retrying (3/10)", { retrying: true }),
          at("Orin", "", { needs: true }),
        ]),
      ],
    ],
    watchMs: 1800,
    hollowUntil: TWO_HALVES,
  },
  // The turn ends 60 ms into a change.
  "stop-mid": {
    width: 640,
    before: r([at("Yuna", "Thinking")]),
    steps: [
      [0, r([at("Yuna", "Read is running")])],
      [60, none],
    ],
    watchMs: 1000,
    hollowUntil: TWO_HALVES,
  },
  // The turn ends and the next starts 180 ms later.
  "stop-restart": {
    width: 640,
    before: r([at("Yuna", "Writing a reply")]),
    steps: [
      [0, none],
      [180, r([at("Yuna", "Thinking")])],
    ],
    watchMs: 1400,
    hollowUntil: TWO_HALVES,
  },
  "replay-solo": { ...replayed(replaySolo), hollowUntil: TWO_HALVES },
  "replay-pair": replayed(replayPair),
  "replay-team": replayed(replayTeam),
};

/**
 * The ring's tone beside the words: someone needs the owner while the words of their work still
 * dwell, and goes back to work. The ring turns amber only with "Needs you", and back only with the
 * work's words (Mira, pli_00931cd7).
 */
const TONES: Record<string, Scene> = {
  "needs-after-work": {
    width: 640,
    before: r([at("Yuna", "Writing a reply")]),
    steps: [
      [0, r([at("Yuna", "Thinking")])],
      [400, r([at("Yuna", "", { needs: true })])],
    ],
    watchMs: 1600,
    tones: {
      "Writing a reply": "working",
      Thinking: "working",
      "Yuna · Needs you": "attention",
    },
  },
  "work-after-needs": {
    width: 640,
    before: r([at("Yuna", "", { needs: true })]),
    steps: [
      [0, r([at("Yuna", "Thinking")])],
      [400, r([at("Yuna", "Read is running")])],
    ],
    watchMs: 1600,
    tones: {
      "Yuna · Needs you": "attention",
      Thinking: "working",
      "Read is running": "working",
    },
  },
};

/** Every scene, with the pause the line shows when agents stopped in a loop. */
export function scenesOf(paused: LinePause): Record<string, Scene> {
  const SCENES: Record<string, Scene> = {
    start: { width: 640, before: none, steps: [[0, r([at("Yuna", "Thinking")])]], watchMs: 480 },
    change: {
      width: 640,
      before: r([at("Yuna", "Thinking")]),
      steps: [
        [0, r([at("Yuna", "Read is running")])],
        [48, r([at("Yuna", "Bash is running")])],
        [1200, r([at("Yuna", "Writing a reply")])],
      ],
      watchMs: 1760,
      hollowUntil: TWO_HALVES,
    },
    // A clause's words change to longer ones and to shorter ones, with a clause after it that
    // stays: however far the places move, they stop at `enter`, and the separator between the two
    // rides at the end of the first place (Mira, pli_23951450 and pli_da3097db).
    "cross-long": {
      width: 640,
      before: r([at("Yuna", "Thinking")], left("Haru")),
      steps: [[0, r([at("Yuna", "Waiting for the release workflow to finish")], left("Haru"))]],
      watchMs: 760,
      settlesBy: motion.enterMs,
      hollowUntil: TWO_HALVES,
    },
    "cross-short": {
      width: 640,
      before: r([at("Yuna", "Thinking")], left("Haru")),
      steps: [[0, r([at("Yuna", "Waiting")], left("Haru"))]],
      watchMs: 760,
      settlesBy: motion.enterMs,
      hollowUntil: TWO_HALVES,
    },
    stop: {
      width: 640,
      before: r([at("Yuna", "Writing a reply")]),
      steps: [[0, none]],
      watchMs: 480,
    },
    // A message the owner routes to a joined agent: the reply stays "Sending your message" until
    // that agent's turn works, as `WorkspaceConversation` holds it, and the agent's status arrives
    // 120 ms after the send call returns.
    send: {
      width: 640,
      before: none,
      steps: [
        [0, r([at("Yuna", "Sending your message")])],
        [1020, r([at("Haru", "Waiting")])],
        [1900, r([at("Haru", "Thinking")])],
      ],
      watchMs: 2400,
      hollowUntil: TWO_HALVES,
    },
    // The same, with the agent's status 600 ms late.
    "send-slow": {
      width: 640,
      before: none,
      steps: [
        [0, r([at("Yuna", "Sending your message")])],
        [1500, r([at("Haru", "Waiting")])],
      ],
      watchMs: 2100,
      hollowUntil: TWO_HALVES,
    },
    join: {
      width: 640,
      before: r([at("Yuna", "Writing a reply")]),
      steps: [[0, r([at("Yuna", "Writing a reply"), at("Haru", "Read is running")])]],
      watchMs: 560,
      hollowUntil: TWO_HALVES,
    },
    leave: {
      width: 640,
      before: r([
        at("Yuna", "Writing a reply"),
        at("Haru", "Read is running"),
        at("Eren", "Thinking"),
      ]),
      steps: [[0, r([at("Yuna", "Writing a reply"), at("Eren", "Thinking")])]],
      watchMs: 560,
      hollowUntil: TWO_HALVES,
    },
    "leave-last": {
      width: 640,
      before: r([at("Yuna", "Writing a reply"), at("Haru", "Read is running")]),
      steps: [[0, r([at("Yuna", "Writing a reply")])]],
      watchMs: 560,
      hollowUntil: TWO_HALVES,
    },
    background: {
      width: 640,
      before: r([at("Yuna", "Writing a reply")]),
      steps: [[0, r([], left("Yuna"))]],
      watchMs: 560,
      hollowUntil: TWO_HALVES,
    },
    needs: {
      width: 640,
      before: r([at("Yuna", "Writing a reply"), at("Haru", "Read is running")]),
      steps: [[0, r([at("Yuna", "Writing a reply"), at("Haru", "", { needs: true })])]],
      watchMs: 560,
      hollowUntil: TWO_HALVES,
    },
    retry: {
      width: 640,
      before: r([at("Yuna", "Writing a reply"), at("Haru", "Read is running")]),
      steps: [
        [0, r([at("Yuna", "Writing a reply"), at("Haru", "Retrying (2/10)", { retrying: true })])],
        [
          1000,
          r([
            at("Yuna", "Writing a reply"),
            at("Haru", "Retrying (3/10, 30s)", { retrying: true }),
          ]),
        ],
      ],
      watchMs: 1560,
      hollowUntil: TWO_HALVES,
    },
    many: {
      width: 420,
      before: r(
        TEAM.map((name, i) => at(name, ["Writing a reply", "Read is running", "Thinking"][i % 3]!)),
      ),
      steps: [
        [
          0,
          r(
            TEAM.slice(0, 5).map((name, i) =>
              at(name, ["Writing a reply", "Read is running", "Thinking"][i % 3]!),
            ),
          ),
        ],
      ],
      watchMs: 560,
      hollowUntil: TWO_HALVES,
    },
    paused: {
      width: 640,
      before: r([], null, paused),
      steps: [[0, r([at("Yuna", "Thinking")])]],
      watchMs: 560,
      hollowUntil: TWO_HALVES,
    },
  };

  return { ...SCENES, ...STRESS, ...TONES };
}
