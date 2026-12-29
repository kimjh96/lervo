// The motion harness's eyes (ADE motion, "The six motion rules"): what a person would see in a
// scene's place, how visible each text is and where its probes stand, and which elements join or
// leave it.

/** What one frame of a scene shows. */
export interface Frame {
  /** The highest painted opacity of each named text in the place. */
  readonly values: Readonly<Record<string, number>>;
  /**
   * Each separator in the place, in order, with how much of it shows and how much the most visible
   * name on each side of it shows: opacity times the share no clipping cuts off.
   */
  readonly separators: readonly {
    at: number;
    before: number;
    after: number;
    /** The separator's own opacity, and the lower opacity of the names right beside it. */
    opacity: number;
    beside: number;
    /** The opacity of the name right before it, which a comma that stays rests against. */
    previous: number;
  }[];
  /** How many of the followed names show whole, so a driver can count the separators they need. */
  readonly whole: number;
  /** Each probe's box, and `text` for the box of the place's text. */
  readonly boxes: Readonly<Record<string, readonly [number, number, number, number]>>;
  /** The item `Reading.leaving` names, while it leaves: its painted opacity and its width. */
  readonly leaving?: { readonly opacity: number; readonly width: number } | null;
  /** The marks with a match that plays an endless animation, such as a breath that runs. */
  readonly loops: readonly string[];
}

/** What a driver asks a frame for: the texts to follow and the separator between names. */
export interface Reading {
  readonly values?: readonly string[];
  readonly names?: readonly string[];
  readonly separator?: string;
  /**
   * Elements a component draws, which the harness cannot mark, to read as probes: a name for each
   * selector, such as `{ message: "p" }`. The first match inside the place counts.
   */
  readonly elements?: Readonly<Record<string, string>>;
  /** A selector for the item that leaves, read while it is there. */
  readonly leaving?: string;
  /**
   * Elements with no words to follow, such as an icon, read by how visible their most visible
   * match is: a name for each selector, read into `values`. A selector that ends in `::after`
   * reads that pseudo-element.
   */
  readonly marks?: Readonly<Record<string, string>>;
  /**
   * Elements a mask cuts a circle out of, such as a mark the next mark of its group overlaps: a
   * name for each selector, and each match's circle radius read as the width of a probe named for
   * it and its place among the matches, such as `cut1`. A match with no mask reads 0.
   */
  readonly cuts?: Readonly<Record<string, string>>;
}

/** An element's opacity as painted: its own times every ancestor's, and 0 when it is hidden. */
function seen(element: Element | null): number {
  if (element === null) return 0;
  if (getComputedStyle(element).visibility === "hidden") return 0;
  let opacity = 1;
  for (let box: Element | null = element; box !== null; box = box.parentElement)
    opacity *= Number(getComputedStyle(box).opacity);
  return opacity;
}

/** The part of a text's box that no clipping ancestor cuts off, and the whole box. */
function clipped(node: Text): { whole: DOMRect; shown: DOMRect } {
  const range = document.createRange();
  range.selectNodeContents(node);
  const whole = range.getBoundingClientRect();
  let [left, top, right, bottom] = [whole.left, whole.top, whole.right, whole.bottom];
  for (let box = node.parentElement; box !== null; box = box.parentElement) {
    const style = getComputedStyle(box);
    const edge = box.getBoundingClientRect();
    if (style.overflowX !== "visible")
      [left, right] = [Math.max(left, edge.left), Math.min(right, edge.right)];
    if (style.overflowY !== "visible")
      [top, bottom] = [Math.max(top, edge.top), Math.min(bottom, edge.bottom)];
  }
  return {
    whole,
    shown: new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top)),
  };
}

/**
 * How much of a text a person sees: its opacity times the share of its box that no clipping
 * ancestor cuts off, such as a place whose space closes around it.
 */
function visible(node: Text): number {
  const opacity = seen(node.parentElement);
  if (opacity === 0) return 0;
  const { whole, shown } = clipped(node);
  const area = whole.width * whole.height;
  if (area === 0) return 0;
  return (opacity * shown.width * shown.height) / area;
}

const textsOf = (place: Element): Text[] => {
  const walker = document.createTreeWalker(place, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
    if ((node.textContent ?? "").trim() !== "") texts.push(node as Text);
  return texts;
};

/**
 * Whether a text paints for a person: a text clipped to a pixel or less both ways, as words only
 * assistive technology reads are, paints nothing a person sees; a text a closing place cuts to no
 * height still holds its place.
 */
function paints(node: Text): boolean {
  const { whole, shown } = clipped(node);
  return whole.width > 0 && (shown.width > 1 || shown.height > 1);
}

const boxOf = (rect: DOMRect) =>
  [rect.x, rect.y, rect.width, rect.height].map((value) => Math.round(value * 100) / 100) as [
    number,
    number,
    number,
    number,
  ];

/** The radius of the circle an element's mask cuts out, as painted now; 0 with no mask. */
function cutOf(element: Element): number {
  const style = getComputedStyle(element);
  const mask = style.getPropertyValue("mask-image") || style.getPropertyValue("-webkit-mask-image");
  if (mask === "" || mask === "none") return 0;
  // The cut is where the transparent stop ends, the first length after the circle's center:
  // WebKit writes `radial-gradient(circle at 23px 50%, rgba(0, 0, 0, 0) 11px, rgb(…) 11px)`.
  const radius = /radial-gradient\([^,]*\sat\s[^,]*,\s*(?:\w+\([^)]*\)|\w+)\s+(-?[\d.]+)px/.exec(
    mask,
  );
  if (radius === null) throw new Error(`a mask the harness cannot read: ${mask}`);
  return Math.round(Number(radius[1]) * 100) / 100;
}

const AFTER = "::after";

/**
 * How visible each match of a mark's selector is. A selector that ends in `::after` reads what a
 * component paints on that pseudo-element, such as a status ring, times its element's opacity.
 */
function marked(place: Element, selector: string): number[] {
  const pseudo = selector.endsWith(AFTER);
  const elements = place.querySelectorAll(pseudo ? selector.slice(0, -AFTER.length) : selector);
  return [...elements].map(
    (each) => seen(each) * (pseudo ? Number(getComputedStyle(each, AFTER).opacity) : 1),
  );
}

/**
 * Whether a match of a mark's selector plays an endless animation. The harness clock runs every
 * animation slowly but keeps its play state, so a paused breath reads as paused.
 */
function loops(place: Element, selector: string): boolean {
  const pseudo = selector.endsWith(AFTER) ? AFTER : null;
  const elements = place.querySelectorAll(
    pseudo === null ? selector : selector.slice(0, -AFTER.length),
  );
  return [...elements].some((each) =>
    each
      .getAnimations({ subtree: pseudo !== null })
      .some(
        (animation) =>
          animation instanceof CSSAnimation &&
          animation.effect instanceof KeyframeEffect &&
          animation.effect.target === each &&
          animation.effect.pseudoElement === pseudo &&
          animation.playState === "running" &&
          animation.effect.getComputedTiming().endTime === Number.POSITIVE_INFINITY,
      ),
  );
}

/** Reads the frame the scene's place shows now. */
export function read(place: Element, reading: Reading): Frame {
  const texts = textsOf(place).map((node) => ({
    text: (node.textContent ?? "").trim(),
    opacity: seen(node.parentElement),
    shows: visible(node),
    paints: paints(node),
  }));
  const values: Record<string, number> = {};
  // Words only assistive technology reads, such as a line's announcement, show nothing.
  for (const value of reading.values ?? [])
    values[value] = Math.max(
      0,
      ...texts
        .filter((each) => each.paints && each.text.includes(value))
        .map((each) => each.opacity),
    );
  // An element with no words, such as an icon, reads as its most visible match.
  for (const [name, selector] of Object.entries(reading.marks ?? {}))
    values[name] = Math.max(0, ...marked(place, selector));
  const names = reading.names ?? [];
  const isName = (text: string) => names.some((name) => text.includes(name));
  const separators: Frame["separators"][number][] = [];
  if (reading.separator !== undefined)
    texts.forEach((each, index) => {
      if (each.text !== reading.separator) return;
      // A separator stands between the names that show on each side, however many leave between.
      const most = (side: typeof texts) =>
        Math.max(0, ...side.filter((other) => isName(other.text)).map((other) => other.shows));
      const before = most(texts.slice(0, index));
      const after = most(texts.slice(index + 1));
      // The names right beside it, the one it may belong to among them.
      const near = [
        texts.slice(0, index).findLast((other) => isName(other.text)),
        texts.slice(index + 1).find((other) => isName(other.text)),
      ].filter((other) => other !== undefined);
      const beside = Math.min(1, ...near.map((other) => other.opacity));
      const previous = texts.slice(0, index).findLast((other) => isName(other.text))?.opacity ?? 0;
      separators.push({ at: each.shows, before, after, opacity: each.opacity, beside, previous });
    });
  const boxes: Record<string, [number, number, number, number]> = {};
  for (const probe of place.querySelectorAll<HTMLElement>("[data-probe]"))
    boxes[probe.dataset.probe ?? ""] = boxOf(probe.getBoundingClientRect());
  for (const [name, selector] of Object.entries(reading.elements ?? {})) {
    const element = place.querySelector(selector);
    if (element !== null) boxes[name] = boxOf(element.getBoundingClientRect());
  }
  for (const [name, selector] of Object.entries(reading.cuts ?? {}))
    place.querySelectorAll(selector).forEach((element, index) => {
      boxes[`${name}${index}`] = [0, 0, cutOf(element), 0];
    });
  // The text's box joins the boxes of the texts that paint, so a block's width does not hide it.
  const painted = textsOf(place)
    .filter((node) => seen(node.parentElement) > 0 && paints(node))
    .map((node) => clipped(node).whole);
  const left = Math.min(...painted.map((rect) => rect.left));
  const top = Math.min(...painted.map((rect) => rect.top));
  boxes.text =
    painted.length === 0
      ? [0, 0, 0, 0]
      : boxOf(
          new DOMRect(
            left,
            top,
            Math.max(...painted.map((rect) => rect.right)) - left,
            Math.max(...painted.map((rect) => rect.bottom)) - top,
          ),
        );
  const whole = names.filter((name) =>
    texts.some((each) => each.text.includes(name) && each.shows >= 0.95),
  ).length;
  const gone = reading.leaving === undefined ? null : place.querySelector(reading.leaving);
  const leaving =
    gone === null ? null : { opacity: seen(gone), width: gone.getBoundingClientRect().width };
  const looping = Object.entries(reading.marks ?? {})
    .filter(([, selector]) => loops(place, selector))
    .map(([name]) => name);
  return { values, separators, boxes, whole, leaving, loops: looping };
}

/** Counts the elements that join or leave the place, so a driver knows the frames they did. */
export function watch(place: Element): () => number {
  let changes = 0;
  const count = (records: readonly MutationRecord[]) => {
    for (const record of records)
      changes += [...record.addedNodes, ...record.removedNodes].filter(
        (node) => node.nodeType === Node.ELEMENT_NODE,
      ).length;
  };
  const observer = new MutationObserver(count);
  observer.observe(place, { childList: true, subtree: true });
  return () => {
    count(observer.takeRecords());
    const counted = changes;
    changes = 0;
    return counted;
  };
}
