import { createContext, type PropsWithChildren, useContext, useState } from "react";
// Which tool lines are open is presentation state that performs no I/O, which the ADE convention
// lets a view keep ("Encapsulation").
// eslint-disable-next-line no-restricted-imports -- presentation state, no I/O
import { createStore, type StoreApi, useStore } from "zustand";

/**
 * Which tool lines of one conversation the user opened, each by its row's name (`rowOf`): a session
 * host that starts again can give a line's item ID to another item. It is view state, not
 * conversation data.
 */
interface ToolLinesState {
  readonly opened: ReadonlySet<string>;
  readonly toggle: (line: string) => void;
}

type ToolLinesStore = StoreApi<ToolLinesState>;

/** A store for one conversation's tool lines, with `opened` open at first. */
export function createToolLinesStore(opened: Iterable<string> = []): ToolLinesStore {
  return createStore<ToolLinesState>()((set) => ({
    opened: new Set(opened),
    toggle: (line) =>
      set((state) => {
        const next = new Set(state.opened);
        if (!next.delete(line)) next.add(line);
        return { opened: next };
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

/** Whether the tool line in the row `line` names is open, and how to open or close it. */
export function useToolLine(line: string): readonly [opened: boolean, toggle: () => void] {
  const store = useToolLinesStore();
  const opened = useStore(store, (state) => state.opened.has(line));
  const toggle = useStore(store, (state) => state.toggle);
  return [opened, () => toggle(line)];
}
