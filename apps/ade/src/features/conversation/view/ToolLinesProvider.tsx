import { createContext, type PropsWithChildren, useContext, useState } from "react";
// Which tool lines are open is presentation state that performs no I/O, which the ADE convention
// lets a view keep ("Encapsulation").
// eslint-disable-next-line no-restricted-imports -- presentation state, no I/O
import { createStore, type StoreApi, useStore } from "zustand";

/** Which tool lines of one conversation the user opened. It is view state, not conversation data. */
interface ToolLinesState {
  readonly opened: ReadonlySet<string>;
  /** How many times the user opened or closed a line, so the list can keep it in place. */
  readonly toggles: number;
  /** How many of those toggles opened a line, the only ones that can push the list's end away. */
  readonly opens: number;
  readonly toggle: (itemId: string) => void;
}

type ToolLinesStore = StoreApi<ToolLinesState>;

/** A store for one conversation's tool lines, with `opened` open at first. */
export function createToolLinesStore(opened: Iterable<string> = []): ToolLinesStore {
  return createStore<ToolLinesState>()((set) => ({
    opened: new Set(opened),
    toggles: 0,
    opens: 0,
    toggle: (itemId) =>
      set((state) => {
        const next = new Set(state.opened);
        const opening = !next.delete(itemId);
        if (opening) next.add(itemId);
        return {
          opened: next,
          toggles: state.toggles + 1,
          opens: state.opens + (opening ? 1 : 0),
        };
      }),
  }));
}

const ToolLinesContext = createContext<ToolLinesStore | null>(null);

/**
 * Keeps the open tool lines of the conversation `conversation` names. They stay open while their
 * rows leave and return to view, and a different conversation starts with every line closed. The
 * pane stays mounted when its conversation changes, so the store is replaced during render
 * instead of remounting the list.
 */
export function ToolLinesProvider(
  props: PropsWithChildren<{ conversation: object; opened?: Iterable<string> }>,
) {
  const [state, setState] = useState(() => ({
    conversation: props.conversation,
    store: createToolLinesStore(props.opened),
  }));
  if (state.conversation !== props.conversation)
    setState({ conversation: props.conversation, store: createToolLinesStore() });
  return (
    <ToolLinesContext.Provider value={state.store}>{props.children}</ToolLinesContext.Provider>
  );
}

function useToolLinesStore(): ToolLinesStore {
  const store = useContext(ToolLinesContext);
  if (store === null) throw new Error("Tool lines render inside ToolLinesProvider.");
  return store;
}

/** How many times the user opened or closed a tool line of this conversation. */
export function useToolLineToggles(): number {
  return useStore(useToolLinesStore(), (state) => state.toggles);
}

/** How many times the user opened a tool line of this conversation. */
export function useToolLineOpens(): number {
  return useStore(useToolLinesStore(), (state) => state.opens);
}

/** Whether the tool line `itemId` is open, and how to open or close it. */
export function useToolLine(itemId: string): readonly [opened: boolean, toggle: () => void] {
  const store = useToolLinesStore();
  const opened = useStore(store, (state) => state.opened.has(itemId));
  const toggle = useStore(store, (state) => state.toggle);
  return [opened, () => toggle(itemId)];
}
