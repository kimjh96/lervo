// One conversation's turn summaries, read from the core (Lervo ADE sessions, "The turn summary").
import { TURN_SUMMARY_MAX_TURNS, type TurnSummary } from "@lervo/session-host-contract";
import { createStore, type StoreApi } from "zustand";

import { type ApplicationCommands, failureCode } from "../../../ports";
import type { TurnWindow } from "./turns";

/**
 * What the core recorded about one turn, once asked: its summary, null when it has none, or the
 * code of a failure. A failed turn is not asked again until the conversation reopens, so a core
 * that keeps failing is not asked on every render.
 */
export type TurnSummaryEntry =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly summary: TurnSummary | null }
  | { readonly state: "failed"; readonly code: string };

export interface TurnSummariesState {
  readonly entries: Readonly<Record<string, TurnSummaryEntry>>;
  /** Turns whose summary card the user opened. */
  readonly opened: ReadonlySet<string>;
  /** How many times the user opened or closed a card, so the list can keep its line in place. */
  readonly toggles: number;
  /** How many of those toggles opened a card, the only ones that can push the list's end away. */
  readonly opens: number;
  readonly toggle: (turn: string) => void;
  /** Asks the core once for a turn's summary, with the other turns its page asks for. */
  readonly load: (turn: string, window: TurnWindow) => void;
}

/**
 * Reads the summaries of up to `TURN_SUMMARY_MAX_TURNS` turns, in ascending start order, from the
 * core in one request: each turn's summary in the order asked, or null.
 */
export type Summarize = (
  windows: readonly TurnWindow[],
) => Promise<readonly (TurnSummary | null)[]>;
export type TurnSummariesStore = StoreApi<TurnSummariesState>;

/** Reads a workspace's turn summaries through the core's `turn.summary`. */
export function turnSummarizer(commands: ApplicationCommands, workspaceId: string): Summarize {
  return async (windows) => {
    const result = await commands.run("turn.summary", { workspaceId, turns: [...windows] });
    return windows.map((_, index) => result.turns[index] ?? null);
  };
}

/** A turn a line asked for, waiting for the request that carries its page. */
interface Asked {
  readonly turn: string;
  readonly window: TurnWindow;
}

/**
 * The requests that carry `asked`: in ascending start order, as the core takes them, and at most
 * `TURN_SUMMARY_MAX_TURNS` each.
 */
function requestsOf(asked: readonly Asked[]): Asked[][] {
  const ordered = [...asked].sort((a, b) => a.window.startedAtMs - b.window.startedAtMs);
  const requests: Asked[][] = [];
  for (let start = 0; start < ordered.length; start += TURN_SUMMARY_MAX_TURNS)
    requests.push(ordered.slice(start, start + TURN_SUMMARY_MAX_TURNS));
  return requests;
}

/** A store for one conversation's turn summaries, with `ready` summaries known at first. */
export function createTurnSummariesStore(
  summarize: Summarize,
  ready: Readonly<Record<string, TurnSummary | null>> = {},
  opened: Iterable<string> = [],
): TurnSummariesStore {
  return createStore<TurnSummariesState>()((set, get) => {
    const settle = (turn: string, entry: TurnSummaryEntry) =>
      set((state) => ({ entries: { ...state.entries, [turn]: entry } }));
    // The lines of one page ask while it renders, in one task; the turns they asked for go to the
    // core together once that task ends, instead of one request per line (pli_5ec130e5).
    let asked: Asked[] = [];
    const flush = () => {
      const requests = requestsOf(asked);
      asked = [];
      for (const request of requests)
        summarize(request.map((each) => each.window)).then(
          (summaries) =>
            request.forEach(({ turn }, index) =>
              settle(turn, { state: "ready", summary: summaries[index] ?? null }),
            ),
          (failure: unknown) => {
            const code = failureCode(failure);
            for (const { turn } of request) settle(turn, { state: "failed", code });
          },
        );
    };
    return {
      entries: Object.fromEntries(
        Object.entries(ready).map(
          ([turn, summary]) => [turn, { state: "ready", summary }] as const,
        ),
      ),
      opened: new Set(opened),
      toggles: 0,
      opens: 0,
      toggle: (turn) =>
        set((state) => {
          const opened = new Set(state.opened);
          const opening = !opened.delete(turn);
          if (opening) opened.add(turn);
          return { opened, toggles: state.toggles + 1, opens: state.opens + (opening ? 1 : 0) };
        }),
      load: (turn, window) => {
        if (get().entries[turn] !== undefined) return;
        settle(turn, { state: "loading" });
        if (asked.push({ turn, window }) === 1) queueMicrotask(flush);
      },
    };
  });
}
