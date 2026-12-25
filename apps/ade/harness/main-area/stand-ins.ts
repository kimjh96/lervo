// What the main area harness's page answers in place of the app's adapters and its conversation
// source: they do nothing, and keep what a driver reads back.
import type { ConversationSource } from "../../src/features/conversation/model/source";
import type { Adapters } from "../../src/ports/context";
import type { ViewMove } from "../../src/ports/view-moves";
import { noPageScrolls } from "../page-scrolls";

/** Answers every use of it with itself, and does nothing. */
const quiet: unknown = new Proxy(() => "", {
  get: (_target, key) => (key === "then" ? undefined : quiet),
  apply: () => "",
});

/** The moves the conversation recorded, for a driver to read. */
const moves: ViewMove[] = [];

/** The moves recorded since the last call. */
export const takeMoves = (): ViewMove[] => moves.splice(0);

/** Adapters that do nothing but keep those moves. */
export const ADAPTERS = new Proxy(
  {
    viewMoves: { record: (move) => void moves.push(move) },
    pageScrolls: noPageScrolls,
  } satisfies Partial<Adapters> as object,
  { get: (known, key) => (Reflect.get(known, key) as unknown) ?? quiet },
) as Adapters;

/** How often the pane has asked for the page before the one it opened with. */
let earlierAsked = 0;

export const asked = () => earlierAsked;

/** Counts from none again, as a conversation opens. */
export function forgetAsked(): void {
  earlierAsked = 0;
}

/** A source that only counts the earlier pages asked of it. */
export const SOURCE = new Proxy({} as ConversationSource, {
  get: (_target, key) =>
    key === "loadEarlier"
      ? () => {
          earlierAsked += 1;
          return Promise.resolve();
        }
      : quiet,
});
