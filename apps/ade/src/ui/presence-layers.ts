import type { ReactNode } from "react";

/** Content a place is asked to show: what names it, and what it renders. */
export interface Wanted {
  readonly key: string;
  readonly node: ReactNode;
}

/** One layer of a place: content that shows, arrives, or leaves in it. */
export interface Layer extends Wanted {
  /** Stays with the layer's element while its content changes before it shows (rule 1). */
  readonly id: number;
  /** Shown at once with the place's first paint, or turned back whole, so it plays no arrival. */
  readonly still: boolean;
  /**
   * Fades out: `replaced` when new content takes its place, which it leaves over
   * `motion.duration.change` (rule 3), or `removed` when the place empties, over `leave`.
   */
  readonly leaving: false | "replaced" | "removed";
  /** Arrives once the content leaving before it is gone (rule 3): its arrival starts late. */
  readonly delayed: boolean;
  /** Came back while it was leaving: its leaving fade runs backward from where it was. */
  readonly returning: boolean;
}

/**
 * What a place shows, and what waits (ADE motion, "The six motion rules"): its layers, the change
 * that waits for the shown content's dwell, and which content dwells.
 */
export interface PresenceState {
  readonly layers: readonly Layer[];
  /** The latest change that waits for the dwell (rules 1 and 2); `removal` empties the place. */
  readonly pending: Wanted | "removal" | null;
  /** The id of the shown layer while it dwells: whole for less than `motion.duration.dwell`. */
  readonly dwelling: number | null;
  readonly nextId: number;
}

/** The state of a place that mounts with `wanted`, shown at once or arriving. */
export function initialPresence(wanted: Wanted | null, arrives: boolean): PresenceState {
  return {
    layers:
      wanted === null
        ? []
        : [{ ...wanted, id: 0, still: !arrives, leaving: false, delayed: false, returning: false }],
    pending: null,
    dwelling: null,
    nextId: 1,
  };
}

/** The layer that shows or arrives, as opposed to those that leave. */
export const shownLayer = (state: PresenceState): Layer | undefined =>
  state.layers.find((layer) => layer.leaving === false);

/** What the place will show once nothing waits: the pending change, or the shown layer. */
function target(state: PresenceState): Wanted | null {
  if (state.pending === "removal") return null;
  if (state.pending !== null) return state.pending;
  return shownLayer(state) ?? null;
}

/** Whether `wanted` asks for anything the state does not already show or wait for. */
export function differs(state: PresenceState, wanted: Wanted | null): boolean {
  const now = target(state);
  if (now === null || wanted === null) return now !== wanted;
  return now.key !== wanted.key || now.node !== wanted.node;
}

/**
 * A layer that has not shown yet: it waits for content that still leaves before it arrives. A
 * newer change drops it instead of showing it (rule 1).
 */
const unseen = (state: PresenceState, layer: Layer) =>
  layer.delayed && state.layers.some((other) => other.leaving !== false);

/**
 * The place's next state when it is asked to show `wanted`, or nothing. A change of the content
 * that shows only renews it. While the shown content dwells, the change waits, and a newer one
 * replaces it (rules 1 and 2), unless `urgent`: a failure, or a change the person made. Otherwise
 * the shown content leaves from where it is, and the new content arrives once it is gone (rule 3).
 */
export function want(state: PresenceState, wanted: Wanted | null, urgent: boolean): PresenceState {
  const shown = shownLayer(state);
  if (wanted !== null && shown?.key === wanted.key)
    return {
      ...state,
      pending: null,
      layers: state.layers.map((layer) =>
        layer === shown ? { ...layer, node: wanted.node } : layer,
      ),
    };
  if (shown === undefined && wanted === null) return { ...state, pending: null };
  if (shown !== undefined && state.dwelling === shown.id && !urgent)
    return { ...state, pending: wanted ?? "removal" };
  return admit(state, wanted);
}

function admit(state: PresenceState, wanted: Wanted | null): PresenceState {
  const shown = shownLayer(state);
  const back =
    wanted === null
      ? undefined
      : state.layers.find((layer) => layer.leaving !== false && layer.key === wanted.key);
  const layers: Layer[] = state.layers.filter((layer) => layer.leaving !== false && layer !== back);
  let nextId = state.nextId;
  if (shown !== undefined && !unseen(state, shown))
    layers.push({ ...shown, leaving: wanted === null ? "removed" : "replaced", returning: false });
  if (back !== undefined && wanted !== null)
    layers.push({ ...back, node: wanted.node, leaving: false, returning: true });
  else if (wanted !== null) {
    // Content that never showed gives its element to the newer content, so the newer content
    // arrives when it would have, once what leaves is gone.
    const reused = shown !== undefined && unseen(state, shown) ? shown.id : nextId++;
    layers.push({
      ...wanted,
      id: reused,
      still: false,
      leaving: false,
      delayed: layers.some((layer) => layer.leaving !== false),
      returning: false,
    });
  }
  return { layers, pending: null, dwelling: null, nextId };
}

/** A leaving layer's fade ended: it is gone. One that came back meanwhile stays. */
export function left(state: PresenceState, id: number): PresenceState {
  const gone = state.layers.find((layer) => layer.id === id && layer.leaving !== false);
  return gone === undefined
    ? state
    : { ...state, layers: state.layers.filter((layer) => layer !== gone) };
}

/** A layer that came back is whole again: it shows as usual and never plays an arrival again. */
export function returned(state: PresenceState, id: number): PresenceState {
  if (!state.layers.some((layer) => layer.id === id && layer.returning)) return state;
  const back = state.layers.map((layer) =>
    layer.id === id ? { ...layer, returning: false, still: true } : layer,
  );
  return whole({ ...state, layers: back }, id);
}

/**
 * The shown layer is whole: a person can read it, so it dwells from now (rule 2). Its arrival is
 * over, so it turns still: a layer that kept its arrival replayed it whenever its place came back
 * from `display: none`, as the reply card's placeholder faded in again over `enter` each time the
 * field cleared (pli_8fb50d30).
 */
export function whole(state: PresenceState, id: number): PresenceState {
  const shown = shownLayer(state);
  if (shown?.id !== id || (shown.still && state.dwelling === id)) return state;
  return {
    ...state,
    layers: state.layers.map((layer) => (layer === shown ? { ...layer, still: true } : layer)),
    dwelling: id,
  };
}

/** The dwell is over: the change that waited, the latest one, now takes the place. */
export function dwelt(state: PresenceState, id: number): PresenceState {
  if (state.dwelling !== id) return state;
  const ended = { ...state, dwelling: null };
  if (state.pending === null) return ended;
  return admit(ended, state.pending === "removal" ? null : state.pending);
}
