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
   * Loads the chunk unless it is loaded or loading; resolves to the view, or to null when the load
   * failed, which the chunk's state then shows. A load after a failure imports again.
   */
  load(): Promise<View | null>;
  state(): ChunkState<View>;
  subscribe(listener: () => void): () => void;
}

const waiting = { kind: "waiting" } as const;
const failed = { kind: "failed", code: VIEW_UNAVAILABLE } as const;

/**
 * A view chunk loaded by `importView`, which loads the module with its messages
 * (`withMessages`). A failed import is not kept: the next load imports again, so a retry can
 * succeed where a kept rejected promise would fail forever and show nothing.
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
      if (state.kind === "failed") set(waiting);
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
 * `chunk`'s state, loading it whenever `wanted` becomes true. A view that is wanted again after a
 * failure, such as a sheet opened again, loads again; one that stays wanted does not retry on its
 * own, and its failure line offers the retry.
 */
export function useViewChunk<View>(chunk: ViewChunk<View>, wanted = true): ChunkState<View> {
  const state = useSyncExternalStore(chunk.subscribe, chunk.state, chunk.state);
  useEffect(() => {
    if (wanted) void chunk.load();
  }, [chunk, wanted]);
  return state;
}
