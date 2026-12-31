import {
  afterMotion,
  holdStill,
  holdUnder,
  leaveFrom,
  motionsOf,
  pseudoOf,
  restartLeaving,
  valuesOnScreen,
} from "../motion";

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
export interface Ghost {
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
export function copyOf(layer: HTMLElement): Ghost {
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

/** What still moves in a layer and ends: a loop, such as a breath, never does. */
const endingIn = (layer: Element) =>
  motionsOf(layer, { subtree: true }).filter(
    (motion) => motion.effect?.getComputedTiming().iterations !== Infinity,
  );

/** The other copies in a layer's place that still leave. */
const leavingBeside = (views: Element | null, layer: HTMLElement | null) =>
  [...(views?.children ?? [])].filter(
    (other): other is HTMLElement =>
      other !== layer && other instanceof HTMLElement && other.hasAttribute("data-leaving"),
  );

/** What holds the layers under a standing copy's floating surfaces, until it leaves. */
const heldUnder = new WeakMap<Element, readonly Animation[]>();

/**
 * Puts a copy in its layer as it looked: the scroll offsets return, and the copy's own motion, such
 * as an arrival that would replay or a highlight that would sweep, stands at its end. It stands there
 * whole until it leaves (`leave`).
 */
export function place(layer: HTMLElement, ghost: Ghost): void {
  if (layer.childNodes.length > 0) return;
  layer.replaceChildren(...ghost.nodes);
  // The copy's own elements count from the layer's children, as the view's did from its layer.
  const elements = elementsOf(layer);
  for (const [index, top, left] of ghost.scrolls) {
    const element = elements[index];
    if (element === undefined) continue;
    element.scrollTop = top;
    element.scrollLeft = left;
  }
  holdValues(elements, ghost.moving);
  for (const animation of motionsOf(layer, { subtree: true })) {
    const iterations = animation.effect?.getComputedTiming().iterations;
    if (iterations === Infinity) animation.pause();
    else animation.finish();
  }
  const held: Animation[] = [];
  for (const [pseudo, moving] of ghost.movingUnder)
    for (const [index, values] of moving) {
      const element = elements[index];
      if (element !== undefined) held.push(holdUnder(element, pseudo, values));
    }
  heldUnder.set(layer, held);
}

/**
 * Starts a placed copy's leaving, once. Glass the arriving view shows in the same place is marked as
 * shared. `left` runs once the leaving has ended.
 */
export function leave(
  layer: HTMLElement,
  ghost: Ghost,
  arriving: HTMLElement | null,
  left: () => void,
): void {
  if (layer.hasAttribute("data-leaving")) return;
  const elements = elementsOf(layer);
  if (arriving !== null) shareGlass(elements, ghost, arriving);
  // The copy starts leaving only now, so its own motion ends first and its leaving is never
  // finished with it.
  for (const held of heldUnder.get(layer) ?? []) held.cancel();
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

/**
 * Holds the copies that still leave where they are, while the view that replaces them waits: what
 * shows then goes on adding up to one view.
 */
export function pauseLeaving(views: Element | null): void {
  for (const layer of leavingBeside(views, null))
    for (const motion of endingIn(layer)) holdStill(motion);
}

/** Starts the copies that still leave again with the view that arrives, on one clock (rule 3). */
export function restartLeavingOf(views: Element | null): void {
  for (const layer of leavingBeside(views, null)) restartLeaving(layer, endingIn(layer));
}
