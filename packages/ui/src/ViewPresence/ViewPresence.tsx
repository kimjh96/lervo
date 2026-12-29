import { Component, createRef, type ReactNode } from "react";

import {
  afterMotion,
  Arriving,
  leaveFrom,
  motionsOf,
  pseudoOf,
  restartLeaving,
  valuesOnScreen,
} from "../motion";
import styles from "./ViewPresence.module.css";

/** Where a glass surface sits in the window, by the edges it hangs from: its sides and its bottom. */
interface Place {
  readonly left: number;
  readonly width: number;
  readonly bottom: number;
}

/**
 * A still copy of a view that left, the scroll offsets it had, and where its glass sat, in tree
 * order.
 */
interface Ghost {
  readonly id: number;
  readonly nodes: readonly Node[];
  readonly scrolls: readonly (readonly [number, number, number])[];
  readonly glass: readonly (readonly [number, Place])[];
  /** The values on screen of what the view's motion still moved, by tree order. */
  readonly moving: Moving;
  /** The same of the layers a floating surface draws under what it holds, by pseudo-element. */
  readonly movingUnder: ReadonlyMap<string, Moving>;
}

/** Values by CSS name, by the place in tree order of the element that shows them. */
type Moving = ReadonlyMap<number, Readonly<Record<string, string>>>;

/** What marks a glass surface, which a view never fades (ADE motion, "Changing views"). */
const GLASS = "[data-glass]";
/**
 * What a box that fills its view and only places what it holds spreads on itself: it draws nothing,
 * so what it holds fades in its stead, each part as a picture of its own size and not of the whole
 * main area (ADE motion, "Changing views"; pli_6a41303f). The stylesheet reads the mark.
 */
export const viewParts = { "data-view-parts": "" } as const;
/** What marks a glass surface both views show in one place, which stays as one. */
const SHARED = "data-shared";

let nextGhost = 0;

function elementsOf(root: Element): Element[] {
  const elements: Element[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  for (let node: Node | null = walker.currentNode; node !== null; node = walker.nextNode())
    elements.push(node as Element);
  return elements;
}

/**
 * Where an element is laid out, without the transforms its motion applies, so a surface that rises
 * as it arrives is found where it will stand.
 */
function placeOf(element: HTMLElement): Place | null {
  if (element.offsetWidth === 0) return null;
  let left = 0;
  let top = 0;
  for (let box: HTMLElement | null = element; box !== null;) {
    left += box.offsetLeft;
    top += box.offsetTop;
    box = box.offsetParent instanceof HTMLElement ? box.offsetParent : null;
  }
  return { left, width: element.offsetWidth, bottom: top + element.offsetHeight };
}

const samePlace = (a: Place, b: Place) =>
  Math.abs(a.left - b.left) < 1 &&
  Math.abs(a.width - b.width) < 1 &&
  Math.abs(a.bottom - b.bottom) < 1;

const CONTROLS = "select, input, textarea";

/**
 * Gives a copy the state its controls show, which a copy does not keep: it copies attributes, so a
 * select would show its first option, as an agent's model choice showed the first model while its
 * profile left (2026-11-28).
 */
function keepControls(original: Node, copy: Node): void {
  if (!(original instanceof Element) || !(copy instanceof Element)) return;
  const from = [
    ...(original.matches(CONTROLS) ? [original] : []),
    ...original.querySelectorAll(CONTROLS),
  ];
  const to = [...(copy.matches(CONTROLS) ? [copy] : []), ...copy.querySelectorAll(CONTROLS)];
  from.forEach((control, index) => {
    const target = to[index];
    if (control instanceof HTMLSelectElement && target instanceof HTMLSelectElement)
      target.selectedIndex = control.selectedIndex;
    else if (control instanceof HTMLTextAreaElement && target instanceof HTMLTextAreaElement)
      target.value = control.value;
    else if (
      control instanceof HTMLInputElement &&
      target instanceof HTMLInputElement &&
      control.type !== "file"
    ) {
      target.value = control.value;
      target.checked = control.checked;
    }
  });
}

/**
 * The values on screen of what a view's motion still moves, by each element's place in tree order:
 * a part still fading in, a glass surface still opening. A copy that left keeps them as its own,
 * so a view cut off as it arrived leaves from where it was instead of flashing whole, and one that
 * had not shown yet leaves unseen (ADE motion, rules 1 and 3). `under` holds those of the layers
 * an element draws under what it holds, a floating surface's glass and its cap, each by its
 * pseudo-element's name, since they take no value inline and move the same properties.
 */
function movingValues(layer: Element, elements: readonly Element[]) {
  const places = new Map(elements.map((element, index) => [element, index]));
  const own = new Map<number, Record<string, string>>();
  const under = new Map<string, Map<number, Record<string, string>>>();
  for (const animation of motionsOf(layer, { subtree: true })) {
    const effect = animation.effect;
    if (!(effect instanceof KeyframeEffect) || effect.target === null) continue;
    if (effect.getComputedTiming().iterations === Infinity) continue;
    const index = places.get(effect.target);
    if (index === undefined) continue;
    const pseudo = pseudoOf(animation);
    const values = pseudo === null ? own : (under.get(pseudo) ?? new Map());
    if (pseudo !== null) under.set(pseudo, values);
    values.set(index, { ...values.get(index), ...valuesOnScreen(animation) });
  }
  return { own, under };
}

/** Copies how a view looks now, with its scroll offsets and controls, which a copy does not keep. */
function copyOf(layer: HTMLElement): Ghost {
  const scrolls: (readonly [number, number, number])[] = [];
  const glass: (readonly [number, Place])[] = [];
  const all = elementsOf(layer);
  const moving = movingValues(layer, all);
  all.forEach((element, index) => {
    if (element.scrollTop !== 0 || element.scrollLeft !== 0)
      scrolls.push([index, element.scrollTop, element.scrollLeft]);
    const place =
      element instanceof HTMLElement && element.matches(GLASS) ? placeOf(element) : null;
    if (place !== null) glass.push([index, place]);
  });
  const nodes = [...layer.childNodes].map((node) => {
    const copy = node.cloneNode(true);
    keepControls(node, copy);
    if (copy instanceof Element)
      for (const element of [copy, ...copy.querySelectorAll(`[${SHARED}]`)])
        element.removeAttribute(SHARED);
    return copy;
  });
  nextGhost += 1;
  return { id: nextGhost, nodes, scrolls, glass, moving: moving.own, movingUnder: moving.under };
}

/** Writes the values on screen that `movingValues` read as each element's own. */
function holdValues(elements: readonly Element[], moving: Moving): void {
  for (const [index, values] of moving) {
    const element = elements[index];
    if (element instanceof HTMLElement)
      for (const [property, value] of Object.entries(values))
        element.style.setProperty(property, value);
  }
}

/**
 * Marks each glass surface that the arriving view shows where the copy showed one, such as the
 * reply card between two conversations, so the two stand as one surface whose content changes
 * (ADE motion, principle 7). The arriving surface keeps its mark, so its arrival never starts late;
 * the next copy of it drops the mark.
 */
function shareGlass(copy: readonly Element[], ghost: Ghost, arriving: HTMLElement): void {
  const shared: HTMLElement[] = [];
  const candidates = [...arriving.querySelectorAll<HTMLElement>(GLASS)].map(
    (element) => [element, placeOf(element)] as const,
  );
  for (const [index, place] of ghost.glass) {
    const match = candidates.find(
      ([element, other]) => other !== null && !shared.includes(element) && samePlace(place, other),
    );
    const left = copy[index];
    if (match === undefined || left === undefined) continue;
    left.setAttribute(SHARED, "");
    match[0].setAttribute(SHARED, "");
    shared.push(match[0]);
  }
}

/**
 * Puts a copy in its layer as it looked: the scroll offsets return, and the copy's own motion, such
 * as an arrival that would replay or a highlight that would sweep, stands at its end. Glass the
 * arriving view shows in the same place is marked as shared. `left` runs once the copy's leaving
 * has ended.
 */
function place(
  layer: HTMLElement | null,
  ghost: Ghost,
  arriving: HTMLElement | null,
  left: () => void,
): void {
  if (layer === null || layer.childNodes.length > 0) return;
  layer.replaceChildren(...ghost.nodes);
  const elements = elementsOf(layer);
  for (const [index, top, left] of ghost.scrolls) {
    const element = elements[index];
    if (element === undefined) continue;
    element.scrollTop = top;
    element.scrollLeft = left;
  }
  // The copy's own elements count from the layer's children, as the view's did from its layer.
  holdValues(elementsOf(layer), ghost.moving);
  for (const animation of motionsOf(layer, { subtree: true })) {
    const iterations = animation.effect?.getComputedTiming().iterations;
    if (iterations === Infinity) animation.pause();
    else animation.finish();
  }
  if (arriving !== null) shareGlass(elements, ghost, arriving);
  // The copy starts leaving only now, so its own motion ends first and its leaving is never
  // finished with it.
  // Copies of earlier views that still leave start again with this one, on one clock (rule 3).
  for (const other of layer.parentElement?.children ?? [])
    if (other !== layer && other instanceof HTMLElement && other.hasAttribute("data-leaving"))
      restartLeaving(
        other,
        motionsOf(other, { subtree: true }).filter(
          (motion) => motion.effect?.getComputedTiming().iterations !== Infinity,
        ),
      );
  layer.setAttribute("data-leaving", "");
  const leaving = motionsOf(layer, { subtree: true });
  for (const animation of leaving) {
    const target = (animation.effect as KeyframeEffect | null)?.target ?? null;
    const pseudo = pseudoOf(animation);
    if (target === null || pseudo === null) continue;
    const values = ghost.movingUnder.get(pseudo)?.get(elements.indexOf(target));
    if (values !== undefined) leaveFrom(animation, values);
  }
  afterMotion(leaving, left);
}

interface Props {
  view: string;
  /**
   * Whether the first view fades in as it mounts, part by part as a later one does, but in place.
   * Without it the first view is there at once, or fades with the content around it.
   */
  firstArrives?: boolean;
  children: ReactNode;
}

/** How a view arrives: the first in place, a later one with a rise. The marks `data-enter` takes. */
type Arrival = "first" | "changed";

interface State {
  readonly view: string;
  /**
   * Whether the view is arriving: it is the first or it changed, and its arrival has not ended. The
   * mark comes off when the arrival ends, so the rules that find the view's glass stop matching
   * while it streams.
   */
  readonly arriving: Arrival | null;
  readonly ghosts: readonly Ghost[];
}

/**
 * The main area's views (ADE motion, "Changing views"). When `view` changes, the old view fades out
 * over `motion.duration.leave` as a still copy of how it last looked, from the opacity on screen,
 * while the new view fades in over `motion.duration.enter`: the two cross on one clock, so their
 * opacities add up to 1 and the place is never empty (rule 3). A view that had not shown yet
 * leaves from the nothing it showed, so it never shows (rule 1). Neither view fades
 * as a whole, since WebKit draws no backdrop blur inside a fading layer: what holds no glass fades,
 * glass in one view arrives and leaves as a floating surface, and glass both views show in one
 * place stays while only its content changes. The copy is inert
 * markup, not React: the old view unmounts at once, so its sessions close as before, and data it
 * loses, such as a removed workspace, never empties it while it fades. The first view fades in as it
 * mounts only when `firstArrives` says so. A box marked with `viewParts` fades by what it holds.
 *
 * It is a class because only `getSnapshotBeforeUpdate` reads the old view's markup after React
 * decides the change and before React removes it.
 */
export class ViewPresence extends Component<Props, State> {
  // Whether the content around the views arrives, so a view that mounts with it does not fade again.
  static override contextType = Arriving;
  declare context: boolean;
  override state: State = {
    view: this.props.view,
    arriving: this.props.firstArrives === true ? "first" : null,
    ghosts: [],
  };
  private readonly current = createRef<HTMLDivElement>();
  private mounted = false;

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.view === state.view ? null : { view: props.view, arriving: "changed" };
  }

  override getSnapshotBeforeUpdate(previous: Props): Ghost | null {
    const layer = this.current.current;
    if (previous.view === this.props.view || layer === null) return null;
    return copyOf(layer);
  }

  override componentDidMount(): void {
    this.mounted = true;
    if (this.state.arriving !== null) this.endArrival();
  }

  override componentDidUpdate(_previous: Props, _state: State, ghost: Ghost | null): void {
    if (ghost === null) return;
    // The copy leaves as the new view arrives, on the same clock.
    this.setState((state) => ({ ghosts: [...state.ghosts, ghost] }));
    this.endArrival();
  }

  /** Takes the view's mark off once its arrival has ended. */
  private endArrival(): void {
    const layer = this.current.current;
    // The view's arrival ends with its own fade, so its marks come off: a view left marked as
    // arriving replayed its arrival on every part that joined it later, and read as never shown when
    // the next view came (Orin, pli_c222a814).
    const { view } = this.state;
    afterMotion(layer === null ? [] : motionsOf(layer, { subtree: true }), () => {
      if (this.mounted) this.setState((state) => (state.view === view ? { arriving: null } : null));
    });
  }

  /** Drops a copy whose leaving has ended, unless the views unmounted first. */
  private gone(ghost: Ghost): void {
    if (this.mounted)
      this.setState((state) => ({ ghosts: state.ghosts.filter((item) => item !== ghost) }));
  }

  override componentWillUnmount(): void {
    this.mounted = false;
  }

  override render(): ReactNode {
    const { arriving, ghosts, view } = this.state;
    return (
      <div className={styles.views} data-views="">
        <div
          key={view}
          ref={this.current}
          className={styles.view}
          data-enter={arriving ?? undefined}
        >
          {/* A place that mounts with the arriving view fades on the view's clock alone. */}
          <Arriving.Provider value={this.context || arriving !== null}>
            {this.props.children}
          </Arriving.Provider>
        </div>
        {ghosts.map((ghost) => (
          <div
            key={ghost.id}
            ref={(layer) => place(layer, ghost, this.current.current, () => this.gone(ghost))}
            className={styles.view}
            aria-hidden
            inert
          />
        ))}
      </div>
    );
  }
}
