import {
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { motion } from "../design/generated/motion";
import styles from "./Presence.module.css";
import { leavingMs } from "./reduced-motion";
import { marginsOf, moveSpace, sizeOf, type SpaceAxis, spaceStep } from "./space";
import { fadesOf } from "./turned-fades";

const shownOf = (children: ReactNode) =>
  children !== null && children !== undefined && children !== false;

interface Layer {
  readonly key: string;
  /** Present when the place first mounted. */
  readonly mounted?: boolean;
  readonly node: ReactNode;
  readonly leaving: boolean;
  /** Arrived while other content was leaving, so it starts halfway through that leaving. */
  readonly after: boolean;
  /** Came back while it was leaving: its fade runs backward from where it was. */
  readonly returning?: boolean;
  /** Came back once, so it never plays an arrival again. */
  readonly returned?: boolean;
}

/**
 * The motion of anything a view shows only sometimes, or changes in one place (ADE motion,
 * "Coming and going" and "Changing in place"). Content fades in over `motion.duration.enter`.
 * When `children` becomes empty, the last content fades out over `motion.duration.leave` before it
 * unmounts. When `contentKey` changes, the old content fades out and the new fades in halfway
 * through, in the same space, so a button can become its wait and then its result without
 * anything jumping and without two texts reading over each other. The place's space opens,
 * closes, and resizes with its content (ADE motion, "Space"). Leaving content takes no clicks
 * and is hidden from assistive technology. The ADE's lint rule requires this, or a named motion
 * pattern, for every element that comes and goes. Whole views use `ViewPresence`.
 */
export function Presence(props: {
  children: ReactNode;
  /** Names what is shown; a new name crossfades from the old content to the new. */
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
   * or its shadow (ADE motion, principle 13): glass such as "Jump to latest" `rise`s without
   * fading and keeps its glass from the first frame, since WebKit draws no backdrop blur on an
   * element whose opacity animates (ADE craft rules, 14), and an opaque `overlay`, such as a list
   * above the working line, keeps its surface and shadow whole while what the surface holds fades
   * in. Content leaves by fading either way. A `rise` or an `overlay` takes the surface as its one
   * child element and fades what that surface holds, its children, never the surface: content
   * passed straight in, without its surface around it, would not fade, and its own children would.
   */
  arrival?: "fade" | "rise" | "overlay";
}) {
  const present = shownOf(props.children);
  const key = props.contentKey ?? "content";
  const [layers, setLayers] = useState<readonly Layer[]>(
    present ? [{ key, node: props.children, leaving: false, after: false, mounted: true }] : [],
  );
  const [mountEnter] = useState(props.enterOnMount !== false);
  // The layers follow the children during render, so the leaving content is still at hand.
  const current = layers.find((layer) => !layer.leaving);
  if (present && current?.key !== key) {
    // Content that comes back while it is still leaving turns around where it is, instead of
    // starting its arrival again from nothing.
    const back = layers.find((layer) => layer.key === key && layer.leaving);
    const others = layers
      .filter((layer) => layer.key !== key)
      .map((layer) => ({ ...layer, leaving: true, returning: false }));
    setLayers([
      ...others,
      back === undefined
        ? { key, node: props.children, leaving: false, after: others.length > 0 }
        : { ...back, node: props.children, leaving: false, returning: true },
    ]);
  } else if (present && current !== undefined && current.node !== props.children)
    setLayers(
      layers.map((layer) => (layer === current ? { ...layer, node: props.children } : layer)),
    );
  else if (!present && current !== undefined)
    setLayers(layers.map((layer) => ({ ...layer, leaving: true, returning: false })));
  const leaving = layers
    .filter((layer) => layer.leaving)
    .map((layer) => layer.key)
    .join(" ");
  useEffect(() => {
    if (leaving === "") return;
    const timer = setTimeout(
      () => setLayers((all) => all.filter((layer) => !layer.leaving)),
      leavingMs(),
    );
    return () => clearTimeout(timer);
  }, [leaving]);
  const own = useRef<HTMLElement | null>(null);
  useTurnedFades(own, layers, setLayers);
  const Element = props.as ?? "div";
  // A floating surface lies over what is around it, so its place never opens or clips a space.
  const floating = props.arrival === "overlay" || props.arrival === "rise";
  const space = usePlaceSpace(
    floating ? "" : layers.map((layer) => `${layer.key}${layer.leaving ? "-" : "+"}`).join(" "),
    Element === "span" ? "inline" : "block",
  );
  const place = useCallback(
    (node: HTMLElement | null) => {
      own.current = node;
      space(node);
    },
    [space],
  );
  if (layers.length === 0) return null;
  return (
    <Element
      ref={place}
      className={[styles.presence, props.className].filter(Boolean).join(" ")}
      data-inline={Element === "span" ? "" : undefined}
      data-align={props.align}
      data-justify={props.justify}
      data-fill={props.fill === true ? "" : undefined}
    >
      {layers.map((layer) => (
        <Element
          key={layer.key}
          className={styles.layer}
          // A returning layer keeps its leaving fade, which runs backward until it is whole.
          data-leaving={layer.leaving || layer.returning === true ? "" : undefined}
          data-returning={layer.returning === true ? "" : undefined}
          data-enter={(layer.mounted && !mountEnter) || layer.returned === true ? undefined : ""}
          data-arrival={props.arrival === "fade" ? undefined : props.arrival}
          data-after={layer.after ? "" : undefined}
          aria-hidden={layer.leaving ? true : undefined}
          inert={layer.leaving}
        >
          {layer.node}
        </Element>
      ))}
    </Element>
  );
}

/**
 * Turns leaving fades around (ADE motion, principle 6: a new state continues from the current
 * value). A layer whose content came back runs its leaving fade backward from where it was, and
 * one that leaves again runs it forward again; once a returning fade is whole, the layer is
 * shown as usual.
 */
function useTurnedFades(
  place: RefObject<HTMLElement | null>,
  layers: readonly Layer[],
  setLayers: Dispatch<SetStateAction<readonly Layer[]>>,
): void {
  const states = layers
    .map((layer) => `${layer.key}${layer.leaving ? "-" : layer.returning === true ? "<" : "+"}`)
    .join(" ");
  const returning = layers.some((layer) => layer.returning === true);
  useLayoutEffect(() => {
    const element = place.current;
    if (element === null) return;
    const turned: Promise<unknown>[] = [];
    for (const layer of element.children) {
      const back = layer.hasAttribute("data-returning");
      const away = layer.hasAttribute("data-leaving") && !back;
      for (const fade of fadesOf(layer)) {
        if ((back && fade.playbackRate > 0) || (away && fade.playbackRate < 0)) fade.reverse();
        if (back) turned.push(fade.finished);
      }
    }
    if (!returning) return;
    let current = true;
    void Promise.allSettled(turned).then(() => {
      if (!current) return;
      setLayers((all) =>
        all.map((layer) =>
          layer.returning === true ? { ...layer, returning: false, returned: true } : layer,
        ),
      );
    });
    return () => {
      current = false;
    };
  }, [place, states, returning, setLayers]);
}

/**
 * Moves a place's space with its layers (ADE motion, "Space"): it opens when content arrives in an
 * empty place, closes when the last content leaves, and resizes from the old content to the new,
 * each with the content's fade. A place that mounts with its content opens at once. Returns the
 * callback ref for the place's element, which is a `div` or a `span`.
 */
function usePlaceSpace(structure: string, axis: SpaceAxis) {
  const element = useRef<HTMLElement>(null);
  const previous = useRef<string | null>(null);
  const animation = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = structure;
    const place = element.current;
    if (before === null || place === null) return;
    const step = spaceStep(before, structure);
    if (step === "none") return;
    const running = animation.current?.playState === "running";
    if (step === "settle") {
      // The old content is gone, so the place's natural size is the new content's.
      if (!running) animation.current?.cancel();
      else animation.current?.addEventListener("finish", () => animation.current?.cancel());
      return;
    }
    const layers = [...place.children] as HTMLElement[];
    // Content that came back keeps its leaving fade while it turns, so it is told apart by
    // `data-returning`. Read as leaving, it left the place no content to size to: the place closed
    // and held shut, as the start card's participants chip did after a project switch (owner,
    // 2026-11-29).
    const leaving = (layer: HTMLElement) =>
      layer.hasAttribute("data-leaving") && !layer.hasAttribute("data-returning");
    const shown = layers.find((layer) => !leaving(layer));
    const old = layers.filter(leaving);
    const from = running
      ? sizeOf(place, axis)
      : step === "open"
        ? 0
        : Math.max(0, ...old.map((layer) => sizeOf(layer, axis)));
    const margins = marginsOf(place, axis);
    animation.current?.cancel();
    animation.current = moveSpace(place, {
      axis,
      from,
      to: shown === undefined ? 0 : sizeOf(shown, axis),
      // Opening and closing move the place's own margins too, so they never jump.
      ...(step === "open"
        ? { margins: { from: [0, 0] as const, to: margins } }
        : shown === undefined
          ? { margins: { from: margins, to: [0, 0] as const } }
          : {}),
      duration: step === "open" ? motion.enterMs : motion.leaveMs,
      // While old content still lays out, the place would take the larger size, so it holds the
      // new size until the old content is gone; a closing place holds until it unmounts.
      hold: shown === undefined || old.length > 0,
    });
  }, [structure, axis]);
  return useCallback((node: HTMLElement | null) => {
    element.current = node;
  }, []);
}
