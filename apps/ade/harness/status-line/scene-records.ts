// The status line page's records and the shape of its scenes: who is at work, what they do, what
// they left running, and what a scene changes over time. `scenes.ts` builds the scenes from them, and
// `main.tsx` shows the records each scene gives.
import type { BackgroundLine } from "../../src/features/conversation/model/background-line";
import type { LinePause } from "../../src/features/conversation/model/line-content";
import type { LineAgent } from "../../src/features/conversation/model/working-line";

export const TEAM = ["Yuna", "Haru", "Eren", "Orin", "Sena", "Noel"] as const;
export type Name = (typeof TEAM)[number];

/** What the line reads at one moment. */
export interface Records {
  readonly agents: readonly LineAgent[];
  readonly background: BackgroundLine | null;
  readonly pause: LinePause | null;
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
    needsYou: more.needs === true,
    retrying: more.retrying === true,
    activity: more.needs === true ? "Needs you" : activity,
    startedAtMs: -120_000,
  } satisfies LineAgent;
}

/** Work left running after the turns of `names`, one command each. */
export function left(...names: Name[]): BackgroundLine {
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

export const r = (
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
 * The record that makes the clauses' words cross on one clock, which every scene whose sentence or
 * a clause of it stands empty between old words and new names until it lands.
 */
export const TWO_HALVES = "pli_e4f8928f";
