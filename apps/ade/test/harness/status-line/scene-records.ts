// The status line page's records and the shape of its scenes: who is at work, what they do, what
// runs or waits after their turns, and what a scene changes over time. `scenes.ts` builds the scenes
// from them, and `main.tsx` shows the records each scene gives.
import type { RoomPause } from "../../../src/features/conversation/model/room-pause";
import type { LineAgent } from "../../../src/features/conversation/model/working-line";

export const TEAM = ["Yuna", "Haru", "Eren", "Orin", "Sena", "Noel"] as const;
export type Name = (typeof TEAM)[number];

/** What the line reads at one moment. */
export interface Records {
  readonly agents: readonly LineAgent[];
  readonly paused: RoomPause | null;
}

/** An agent at work, or waiting on the owner with `needs`. */
export function at(
  name: Name,
  activity: string,
  more: { needs?: boolean; retrying?: boolean } = {},
) {
  return {
    agentId: `agt_${name}`,
    name,
    lead: name === "Yuna",
    state: more.needs === true ? "needsYou" : "working",
    retrying: more.retrying === true,
    activity: more.needs === true ? "Needs you" : activity,
    startedAtMs: -120_000,
    tasks: [],
    unconfirmed: false,
    waits: [],
  } satisfies LineAgent;
}

/** An agent whose turn ended while a command of its still runs. */
export const left = (name: Name): LineAgent => ({
  ...at(name, "Working"),
  startedAtMs: null,
  tasks: [
    { id: `task_${name}`, kind: "command", description: "pnpm test --watch", startedAtMs: -1 },
  ],
});

/** An agent that only waits for a time. */
export const waits = (name: Name): LineAgent => ({
  ...at(name, "Waiting"),
  state: "waiting",
  startedAtMs: null,
  waits: [
    {
      itemId: `pli_${name}`,
      title: "Count a day of moves",
      on: "time",
      since: "2026-12-29T08:00:00.000Z",
      until: "2099-12-29T11:24:00.000Z",
    },
  ],
});

export const r = (agents: LineAgent[], paused: RoomPause | null = null): Records => ({
  agents,
  paused,
});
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
   * Words, as the line shows them with their agent, that a record turns away from while the words
   * before them are still above half: the line turns back before they show whole.
   */
  readonly fleeting?: string;
  /**
   * The dot's tone beside each of the scene's sentences: the dot takes the tone of the words that
   * come in, not of records whose words still wait (ADE motion, "Working status").
   */
  readonly tones?: Readonly<Record<string, "working" | "attention">>;
}
