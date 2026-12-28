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
   * Fades out over `motion.duration.leave`: `replaced` when new content takes its place and
   * crosses it on one clock (rule 3), or `removed` when the place empties.
   */
  readonly leaving: false | "replaced" | "removed";
  /** Came back while it was leaving: its leaving fade runs backward from where it was. */
  readonly returning: boolean;
  /** Shows nothing yet, as a wait too short to name: nobody has seen it, so it never dwells. */
  readonly empty: boolean;
}

/**
 * What a place shows, and what waits (ADE motion, "The six motion rules"): its layers, the change
 * that waits for the shown content's dwell, and which content dwells.
 */
export interface PresenceState {
  readonly layers: readonly Layer[];
  /** The latest change that waits for the dwell (rules 1 and 2); `removal` empties the place. */
  readonly pending: Wanted | "removal" | null;
  /**
   * The id of the shown layer from when it is whole until something takes its place. `useDwell`
   * times the dwell, and gives `want` a state without this id once the dwell is over.
   */
  readonly dwelling: number | null;
  readonly nextId: number;
}

/** The state of a place that mounts with `wanted`, shown at once or arriving. */
export function initialPresence(wanted: Wanted | null, arrives: boolean): PresenceState {
  return {
    layers:
      wanted === null
        ? []
        : [{ ...wanted, id: 0, still: !arrives, leaving: false, returning: false, empty: false }],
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
 * The place's next state when it is asked to show `wanted`, or nothing. A change of the content
 * that shows only renews it. While the shown content dwells, the change waits, and a newer one
 * replaces it (rules 1 and 2), unless `urgent`: a failure, or a change the person made. Otherwise
 * the shown content leaves from where it is while the new content arrives, on one clock (rule 3).
 * Content cut off before it showed whole leaves the same way, from as far as it came, so of a burst
 * only the latest ever shows whole (rule 1). Content that comes to an empty place while the place's
 * `holder` still arrives shows at once, as anything else drawn into the holder then does, so it
 * fades on the holder's clock alone rather than again inside it (ADE motion, "Coming and going").
 */
export function want(
  state: PresenceState,
  wanted: Wanted | null,
  urgent: boolean,
  holder: "arrives" | "shows" = "shows",
): PresenceState {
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
  return admit(state, wanted, holder === "arrives" && shown === undefined);
}

/** Puts `wanted` in the place; it shows at once when `joins`, its holder's arrival under way. */
function admit(state: PresenceState, wanted: Wanted | null, joins = false): PresenceState {
  const shown = shownLayer(state);
  const back =
    wanted === null
      ? undefined
      : state.layers.find((layer) => layer.leaving !== false && layer.key === wanted.key);
  // Every layer keeps its place in the order: an element that moves is put in again, and its fade
  // starts over from its first frame.
  const layers: Layer[] = state.layers.map((layer) => {
    if (layer === shown)
      return { ...layer, leaving: wanted === null ? "removed" : "replaced", returning: false };
    // Content that comes back while it leaves turns around where it is; it plays no arrival again.
    if (layer === back && wanted !== null)
      return { ...layer, node: wanted.node, still: true, leaving: false, returning: true };
    return layer;
  });
  let nextId = state.nextId;
  if (back === undefined && wanted !== null)
    layers.push({
      ...wanted,
      id: nextId++,
      still: joins,
      leaving: false,
      returning: false,
      empty: false,
    });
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
 * field cleared (pli_8fb50d30). Content that shows nothing yet gives nobody anything to read, so it
 * does not dwell.
 */
export function whole(state: PresenceState, id: number): PresenceState {
  const shown = shownLayer(state);
  if (shown?.id !== id) return state;
  const dwelling = shown.empty ? null : id;
  if (shown.still && state.dwelling === dwelling) return state;
  return {
    ...state,
    layers: state.layers.map((layer) => (layer === shown ? { ...layer, still: true } : layer)),
    dwelling,
  };
}

/**
 * The layer says whether it shows nothing yet. Counted as seen, a wait that ended before its words
 * were due was kept for the dwell, and named itself over what had come in its place. Once it shows
 * something, it dwells from then if it is whole.
 */
export function showsNothing(state: PresenceState, id: number, empty: boolean): PresenceState {
  const layer = state.layers.find((one) => one.id === id);
  if (layer === undefined || layer.empty === empty) return state;
  const next = {
    ...state,
    layers: state.layers.map((one) => (one === layer ? { ...one, empty } : one)),
  };
  if (shownLayer(state) !== layer) return next;
  if (!empty) return layer.still ? whole(next, id) : next;
  return state.dwelling === id ? dwelt(next, id) : next;
}

/** The dwell is over: the change that waited, the latest one, now takes the place. */
export function dwelt(state: PresenceState, id: number): PresenceState {
  if (state.dwelling !== id) return state;
  const ended = { ...state, dwelling: null };
  if (state.pending === null) return ended;
  return admit(ended, state.pending === "removal" ? null : state.pending);
}
