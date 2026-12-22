import { useEffect, useSyncExternalStore } from "react";

/** The code a view shows when its chunk or its messages could not load. */
export const VIEW_UNAVAILABLE = "view_unavailable";

/** What a view loaded as its own chunk has: nothing yet, its view, or a failed load. */
export type ChunkState<View> =
  | { readonly kind: "waiting" }
  | { readonly kind: "loaded"; readonly view: View }
  | { readonly kind: "failed"; readonly code: string };

/** A view the start screen's bundle carries none of, loaded once as its own chunk. */
export interface ViewChunk<View> {
  /**
   * Loads the chunk unless it is loaded, loading, or failed; resolves to the view, or to null when
   * the load failed, which the chunk's state then shows. A failure stays for the process's life.
   */
  load(): Promise<View | null>;
  state(): ChunkState<View>;
  subscribe(listener: () => void): () => void;
}

const waiting = { kind: "waiting" } as const;
const failed = { kind: "failed", code: VIEW_UNAVAILABLE } as const;

/**
 * A view chunk loaded by `importView`, which loads the module with its messages
 * (`withMessages`). A failed load is kept as the failed state, never as a rejected promise, so
 * every view that waits on it shows the failure. It is not imported again: in headless WebKit, a
 * module whose fetch failed failed again without a request when imported again in the same page
 * (pli_6e6faee6), so a new process loads it (`ChunkFailure`'s Restart), as one did in the real
 * window (pli_6500794a). A reload and a second import there were not measured.
 */
export function viewChunk<View>(importView: () => Promise<View>): ViewChunk<View> {
  let state: ChunkState<View> = waiting;
  let loading: Promise<View | null> | null = null;
  const listeners = new Set<() => void>();
  const set = (next: ChunkState<View>) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    load() {
      if (state.kind === "loaded") return Promise.resolve(state.view);
      if (state.kind === "failed") return Promise.resolve(null);
      return (loading ??= importView().then(
        (view) => {
          loading = null;
          set({ kind: "loaded", view });
          return view;
        },
        () => {
          loading = null;
          set(failed);
          return null;
        },
      ));
    },
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * `chunk`'s state, loading it when the view mounts wanted or `wanted` becomes true, so mounting is
 * the act that loads the view. A view whose opener loads the chunk before it mounts the view
 * passes `wanted` false, so one act loads once.
 */
export function useViewChunk<View>(chunk: ViewChunk<View>, wanted = true): ChunkState<View> {
  const state = useSyncExternalStore(chunk.subscribe, chunk.state, chunk.state);
  useEffect(() => {
    if (wanted) void chunk.load();
  }, [chunk, wanted]);
  return state;
}
