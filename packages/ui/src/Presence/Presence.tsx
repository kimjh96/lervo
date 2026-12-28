import {
  type Dispatch,
  Fragment,
  type ReactNode,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { motion } from "@lervo/design-tokens";

import { Arriving } from "../motion";

import { useLayerMotion } from "./layer-motion";
import { OwnLayer } from "./own-layer";
import { usePlaceSpace } from "./place-space";
import styles from "./Presence.module.css";
import {
  differs,
  dwelt,
  initialPresence,
  type Layer,
  type PresenceState,
  showsNothing,
  want,
  type Wanted,
} from "./presence-layers";

const shownOf = (children: ReactNode) =>
  children !== null && children !== undefined && children !== false;

/** What a layer of a place renders, told of the layer it stands in. */
function LayerContent(props: {
  layer: Layer;
  /** Whether what holds the place still arrives. */
  holderArrives: boolean;
  setState: Dispatch<SetStateAction<PresenceState>>;
}) {
  const { layer, setState } = props;
  const { id } = layer;
  const leaving = layer.leaving !== false;
  const own = useMemo(
    () => ({
      leaving,
      setEmpty: (empty: boolean) => setState((current) => showsNothing(current, id, empty)),
    }),
    [id, leaving, setState],
  );
  return (
    <OwnLayer.Provider value={own}>
      <Arriving.Provider value={props.holderArrives || (!leaving && !layer.still)}>
        <Fragment key={layer.key}>{layer.node}</Fragment>
      </Arriving.Provider>
    </OwnLayer.Provider>
  );
}

/**
 * The motion of anything a view shows only sometimes, or changes in one place (ADE motion, "The
 * six motion rules", "Coming and going", and "Changing in place"). Content fades in over
 * `motion.duration.enter`. When `children` becomes empty, the last content fades out over
 * `motion.duration.leave` before it unmounts. When `contentKey` changes, the old content fades out
 * from the opacity on screen while the new content fades in, in the same space, on one clock: the
 * two cross over `enter`, and their opacities sum to one in every frame (rule 3). Content a person has seen whole stays
 * for `motion.duration.dwell` before a change replaces or removes it (rule 2), and of the changes
 * that wait, or that come before their content showed, only the latest shows (rule 1). The place's
 * space opens, closes, and resizes with its content (ADE motion, "Space"). Leaving content takes no
 * clicks and is hidden from assistive technology. The ADE's lint rule requires this, or a named
 * motion pattern, for every element that comes and goes. Whole views use `ViewPresence`.
 */
export function Presence(props: {
  children: ReactNode;
  /** Names what is shown; under a new name, the new content crosses the old in its place. */
  contentKey?: string;
  /** `span` inside a line of controls, such as a header; `div` elsewhere. */
  as?: "div" | "span";
  /**
   * Which edge content keeps while the space changes size. `end` suits a place pinned to the
   * bottom, such as the sidebar footer, so the new content never moves when the old leaves.
   */
  align?: "start" | "end";
  /**
   * Which side content keeps while the space changes width: `end` suits a header's controls, and
   * `center` a wait in the middle of a view.
   */
  justify?: "start" | "end" | "center" | undefined;
  /**
   * An inline place that fills the rest of its line, such as a row's name: it lays out as a block,
   * so text that is too long ends in an ellipsis instead of being cut off.
   */
  fill?: boolean;
  className?: string | undefined;
  /**
   * Whether content present when the place first mounts fades in. A place inside loaded content,
   * such as a tool line's open details in history, passes false, since loaded content does not
   * move (principle 8).
   */
  enterOnMount?: boolean;
  /**
   * How content arrives: it fades in, in the flow, opening its space. A floating surface takes no
   * space and scales from 0.98 at `--overlay-origin`, the edge it hangs from, so nothing clips it
   * or its shadow (ADE motion, principle 13): glass such as "Jump to latest" `rise`s by its
   * tint, its blur's radius, and its shadow, never by its opacity, since WebKit draws no backdrop
   * blur on an element whose opacity animates (ADE craft rules, 14), while what the glass holds
   * fades in on the same clock; it leaves the same way played forward.
   */
  arrival?: "fade" | "rise";
  /**
   * Whether the parent holds the place's space whether or not content shows, as the reply card
   * holds its button's: the place never opens or closes, so nothing beside it moves, and content
   * only fades in and out.
   */
  held?: boolean | undefined;
  /**
   * Whether a change waits for the shown content's dwell (rule 2). It is false for a change the
   * person made, such as closing what they opened, and for a failure, which shows at once. A
   * floating surface opens and closes as the person asks, so it waits only when this is true.
   */
  dwell?: boolean;
}) {
  const wanted: Wanted | null = shownOf(props.children)
    ? { key: props.contentKey ?? "content", node: props.children }
    : null;
  // Content that mounts or comes with an arriving holder fades in with it, not again inside it.
  const holderArrives = useContext(Arriving);
  const [state, setState] = useState(() =>
    initialPresence(wanted, props.enterOnMount !== false && !holderArrives),
  );
  // The layers follow the children during render, so the leaving content is still at hand.
  const urgent = !(props.dwell ?? (props.arrival ?? "fade") === "fade");
  if (differs(state, wanted))
    setState(want(state, wanted, urgent, holderArrives ? "arrives" : "shows"));
  const dwelling = state.dwelling;
  useEffect(() => {
    if (dwelling === null) return;
    const timer = setTimeout(() => setState((current) => dwelt(current, dwelling)), motion.dwellMs);
    return () => clearTimeout(timer);
  }, [dwelling]);
  const own = useRef<HTMLElement | null>(null);
  useLayerMotion(own, state, setState);
  const Element = props.as ?? "div";
  // A floating surface lies over what is around it, and a held place's space is its parent's, so
  // neither place opens or clips a space.
  const floating = props.arrival === "rise";
  const space = usePlaceSpace(
    floating || props.held === true
      ? ""
      : state.layers.map((layer) => `${layer.key}${layer.leaving === false ? "+" : "-"}`).join(" "),
    Element === "span" ? "inline" : "block",
  );
  const place = useCallback(
    (node: HTMLElement | null) => {
      own.current = node;
      space(node);
    },
    [space],
  );
  if (state.layers.length === 0) return null;
  return (
    <Element
      ref={place}
      className={[styles.presence, props.className].filter(Boolean).join(" ")}
      data-inline={Element === "span" ? "" : undefined}
      data-align={props.align}
      data-justify={props.justify}
      data-fill={props.fill === true ? "" : undefined}
    >
      {state.layers.map((layer) => (
        <Element
          key={layer.id}
          data-layer={layer.id}
          className={styles.layer}
          // `data-leaving` is the layer motion's to set, once it has kept the opacity on screen.
          data-returning={layer.returning ? "" : undefined}
          data-enter={layer.still ? undefined : ""}
          data-arrival={props.arrival === "fade" ? undefined : props.arrival}
          aria-hidden={layer.leaving === false ? undefined : true}
          inert={layer.leaving !== false}
        >
          <LayerContent layer={layer} holderArrives={holderArrives} setState={setState} />
        </Element>
      ))}
    </Element>
  );
}
