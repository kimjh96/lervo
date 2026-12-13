import type { TurnSummary } from "@lervo/session-host-contract";
import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useState,
  useSyncExternalStore,
} from "react";

import {
  createTurnSummariesStore,
  type Summarize,
  type TurnSummariesStore,
} from "../model/turn-summaries";
import type { TurnWindow } from "../model/turns";

export type { TurnWindow };

const TurnSummariesContext = createContext<TurnSummariesStore | null>(null);

/**
 * Keeps the turn summaries of the conversation `conversation` names, which `summarize` asks the
 * core for (Lervo ADE sessions, "The turn summary"). Without `summarize`, as with a core that keeps
 * no turn records, no summary shows. The pane stays mounted when its conversation changes, so the
 * store is replaced during render.
 */
export function TurnSummariesProvider(
  props: PropsWithChildren<{
    conversation: object;
    summarize: Summarize | undefined;
    ready?: Readonly<Record<string, TurnSummary | null>>;
    opened?: Iterable<string>;
  }>,
) {
  const make = () =>
    props.summarize === undefined
      ? null
      : createTurnSummariesStore(props.summarize, props.ready, props.opened);
  const [state, setState] = useState(() => ({
    conversation: props.conversation,
    summarize: props.summarize,
    store: make(),
  }));
  if (state.conversation !== props.conversation || state.summarize !== props.summarize)
    setState({ conversation: props.conversation, summarize: props.summarize, store: make() });
  return (
    <TurnSummariesContext.Provider value={state.store}>
      {props.children}
    </TurnSummariesContext.Provider>
  );
}

const UNCHANGING = () => () => undefined;

/** How many times the user opened or closed a turn's summary card in this conversation. */
export function useTurnSummaryToggles(): number {
  const store = useContext(TurnSummariesContext);
  const read = () => store?.getState().toggles ?? 0;
  return useSyncExternalStore(store?.subscribe ?? UNCHANGING, read, read);
}

/** How many times the user opened a turn's summary card in this conversation. */
export function useTurnSummaryOpens(): number {
  const store = useContext(TurnSummariesContext);
  const read = () => store?.getState().opens ?? 0;
  return useSyncExternalStore(store?.subscribe ?? UNCHANGING, read, read);
}

/**
 * Whether the conversation summarizes its turns, a turn's summary entry, whether its card is open,
 * and how to load it and open it. A conversation without summaries has no entry, and loading and
 * opening do nothing.
 */
export function useTurnSummary(turn: string) {
  const store = useContext(TurnSummariesContext);
  const subscribe = store?.subscribe ?? UNCHANGING;
  const readEntry = () => store?.getState().entries[turn];
  const readOpened = () => store?.getState().opened.has(turn) ?? false;
  return {
    summarizes: store !== null,
    entry: useSyncExternalStore(subscribe, readEntry, readEntry),
    opened: useSyncExternalStore(subscribe, readOpened, readOpened),
    // Stable while the turn and store are, so the line asks the core once per turn.
    load: useCallback((window: TurnWindow) => store?.getState().load(turn, window), [store, turn]),
    toggle: useCallback(() => store?.getState().toggle(turn), [store, turn]),
  };
}
