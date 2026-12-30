// The status line's page (Lervo ADE rooms, "The working line"; owner, 2026-12-06): the real
// `WorkingRow`, fed the records of each scene (`scenes.ts`) on a
// virtual clock. `scripts/check-status-line.mjs` drives it in WebKit through `__line` and reads
// every 16 ms frame.
//
// It lives outside `src`, as the catalog does, and reaches the features' internals on purpose: the
// app's own bundle never includes it.
import type { AgentSummary } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createIntl, RawIntlProvider } from "react-intl";

import "../../../src/app/global.css";
import { startMotionsOnTheirFrame } from "@lervo/ui";
import "@lervo/ui/motion.css";
import { useAgentStore } from "../../../src/features/agents";
import { WorkingRow } from "../../../src/features/conversation/view/WorkingRow";
import { defaultLocale, messagesFor, withMessages } from "../../../src/i18n/catalog";
import { type Adapters, AdaptersProvider } from "../../../src/ports";
import { hold, tick } from "../motion/clock";
import { roomsOf } from "./rooms";
import { none, type Records, TEAM } from "./scene-records";
import { scenesOf } from "./scenes";

const SUMMARY = {
  roleId: "core-engineer",
  roleName: "Core Engineer",
  status: "active",
  origin: "team",
  revision: 1,
  mark: null,
} as unknown as AgentSummary;

await withMessages("conversation", () => Promise.resolve());
const intl = createIntl({ locale: defaultLocale, messages: messagesFor(defaultLocale) });

const SCENES = scenesOf({ decider: "Yuna" });

/** Adapters that do nothing: the harness sends nothing anywhere. */
const quiet: unknown = new Proxy(() => "", {
  get: (_target, key) => (key === "then" ? undefined : quiet),
  apply: () => "",
});
const ADAPTERS = new Proxy({} as Adapters, { get: () => quiet });

useAgentStore.setState({
  projectId: "prj_status_line",
  agents: TEAM.map((name) => ({ ...SUMMARY, agentId: `agt_${name}`, displayName: name })),
});

startMotionsOnTheirFrame(document);
const root = createRoot(document.getElementById("root")!);

function render(records: Records, width: number) {
  flushSync(() =>
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider value={ADAPTERS}>
          <div style={{ padding: "var(--space-16) var(--space-24)", width }}>
            {/* The row keeps space.32 free at each side of a conversation, which this width leaves out. */}
            <div data-place="" style={{ marginInline: "calc(-1 * var(--space-32))" }}>
              <WorkingRow line={records.agents} paused={records.paused} live />
            </div>
          </div>
        </AdaptersProvider>
      </RawIntlProvider>,
    ),
  );
  hold();
}

/**
 * How many frames late a component hears that an animation finished. WebKit settles `finished` on a
 * rendering frame, which a loaded host reaches after newer records came, so the check also plays
 * every scene with the end of every move heard late, instead of leaving that order to the host.
 */
let lateFrames = 0;
const heard: { left: number; release: () => void }[] = [];
const animate = Element.prototype.animate;
const finishedOf = Object.getOwnPropertyDescriptor(Animation.prototype, "finished")?.get;
Element.prototype.animate = function (this: Element, ...args: Parameters<Element["animate"]>) {
  const run = animate.apply(this, args);
  if (lateFrames === 0 || finishedOf === undefined) return run;
  const left = lateFrames;
  // Made only for a component that asks, so a cancelled move nobody waits on rejects nothing.
  let late: Promise<Animation> | undefined;
  Object.defineProperty(run, "finished", {
    get: () =>
      (late ??= (finishedOf.call(run) as Promise<Animation>).then(
        (value) =>
          new Promise<Animation>((resolve) => heard.push({ left, release: () => resolve(value) })),
      )),
  });
  return run;
};

/** Moves the motions to `now` and tells the components of each move that ended in time. */
function step(now: number) {
  tick(now);
  for (const each of heard.splice(0)) {
    each.left -= 1;
    if (each.left > 0) heard.push(each);
    else each.release();
  }
}

/**
 * Lets the page run the tasks a change queued, as React's renders and effects, a few turns deep,
 * and holds each motion they made, which else runs on real time until the clock's next tick: on a
 * loaded host the dot's change was over before it, and `tones` failed as `pop at dimmed@1024`.
 */
async function settle() {
  for (let turn = 0; turn < 4; turn += 1) {
    await new Promise<void>((done) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => done();
      channel.port2.postMessage(null);
    });
    hold();
  }
}

/**
 * Moves the line's clock to `now`, once the page did what the timers up to `now` queued. A timer
 * only queues React's render, and a loaded runner starts the driver's next call before that render
 * comes: the dot then stopped or started its breath after the clock had moved instead of before,
 * so the breath stood 16 ms along from there to the end of the scene (pli_faf07358).
 */
async function advance(now: number) {
  await settle();
  step(now);
  await settle();
}

/**
 * A box outside the line whose size changes when a frame needs the page to render. The fake clock
 * moves the line's time, but WebKit sends an animation's `finish` event only in a rendering update,
 * which runs on real time: a frame read without one showed a move that had ended as still holding
 * the line for as many frames as the runner ran between two updates, so a fast runner failed
 * `start` on one run in CI and passed on the next (pli_48f21e6b, 2026-12-08). A resize observation
 * is delivered in the same update after those events are sent.
 */
const marker = document.body.appendChild(document.createElement("div"));
marker.style.cssText =
  "position: absolute; inset-block-start: 0; inset-inline-start: 0; block-size: 1px; inline-size: 1px; pointer-events: none";
let rendered: (() => void) | null = null;
new ResizeObserver(() => {
  const done = rendered;
  rendered = null;
  done?.();
}).observe(marker);

/** Script moves whose end, and stylesheet motions whose start, a rendering update has sent. */
const told = new WeakSet<Animation>();

/** A stylesheet's animation or transition, whose start WebKit sends as an event. */
const fromStylesheet = (animation: Animation): boolean =>
  "animationName" in animation || "transitionProperty" in animation;

/**
 * Waits for one rendering update when a script move ended or a stylesheet motion was made since the
 * last one, as the frame on screen that first shows either has; a frame with neither needs none,
 * which keeps the check fast. The page's first-frame start moves a stylesheet motion back by the
 * time it ran before its start event (`@lervo/ui` motion), and WebKit sends that event only in a
 * rendering update, which runs on real time: a start that came a few frames late found the dot's
 * change 16 to 48 ms along on the clock and moved it back to its start for one frame, as far as
 * the runner's frames happened to fall (pli_1e92b09a). In the frame that makes it, it has not run.
 */
async function sendMotionEvents() {
  const due = document
    .getAnimations()
    .filter((animation) =>
      fromStylesheet(animation)
        ? animation.playState !== "finished" && !told.has(animation)
        : animation.playState === "finished" && !told.has(animation),
    );
  if (due.length === 0) return;
  await new Promise<void>((done) => {
    rendered = done;
    marker.style.inlineSize = marker.style.inlineSize === "1px" ? "2px" : "1px";
  });
  for (const animation of due) told.add(animation);
}

/**
 * One watched frame in one call, so a driver pays one trip to the page a frame: the clock moved to
 * `now` once the driver moved the fake clock, the scene's `steps` due shown, the clock moved to
 * `now` again so the moves they started begin now, a rendering update that sends the starts of the
 * motions they made and tells the components of the moves that ended, and what the line shows. The
 * page runs its queued tasks after each part.
 */
async function frame(name: string, steps: readonly number[], now: number, moved: boolean) {
  if (moved) await advance(now);
  for (const index of steps) {
    show(name, index);
    await settle();
  }
  step(now);
  await settle();
  await sendMotionEvents();
  await settle();
  return read();
}

/** Shows a scene's records before its changes with `index` -1, or after its change `index`. */
function show(name: string, index: number) {
  const scene = SCENES[name];
  if (scene === undefined) throw new Error(`no scene ${name}`);
  const records = index < 0 ? scene.before : scene.steps[index]?.[1];
  if (records === undefined) throw new Error(`no step ${index} in ${name}`);
  render(records, scene.width);
}

/** An element's painted opacity: its own times its ancestors', 0 when hidden. */
function seen(element: Element): number {
  if (getComputedStyle(element).visibility === "hidden") return 0;
  let opacity = 1;
  for (let box: Element | null = element; box !== null; box = box.parentElement)
    opacity *= Number(getComputedStyle(box).opacity);
  return opacity;
}

/** How wide `box` shows inside the boxes that clip it up to `place`, as a closing place does. */
function shownWidth(element: Element, box: DOMRect, place: Element): number {
  let left = box.left;
  let right = box.right;
  for (let at = element.parentElement; at !== null && at !== place; at = at.parentElement) {
    if (getComputedStyle(at).overflowX === "visible") continue;
    const clip = at.getBoundingClientRect();
    left = Math.max(left, clip.left);
    right = Math.min(right, clip.right);
  }
  return right - left;
}

/** The state dot in this frame: where it is, its own opacity, how visible, and its color. */
function dotOf(place: Element) {
  const dot = place.querySelector("[data-strength]");
  if (dot === null) return null;
  const box = dot.getBoundingClientRect();
  const style = getComputedStyle(dot);
  return {
    left: box.left,
    top: box.top,
    own: Number(style.opacity),
    seen: seen(dot),
    color: style.backgroundColor,
    tone: dot.getAttribute("data-tone"),
  };
}

/**
 * The words on the line whose style names an endless animation that none runs, as a working
 * clause's sweep that something cancelled: a cancelled CSS animation stays off while its element
 * stays. A paused one is still there, so a breath held still is not counted.
 */
function stalledOf(place: Element): string[] {
  return [...place.querySelectorAll("*")].flatMap((element) => {
    const style = getComputedStyle(element);
    if (style.animationName === "none") return [];
    if (!style.animationIterationCount.includes("infinite") || seen(element) < 0.05) return [];
    // A sweep and a dot are drawn and never read, so they are named by the words they stand with.
    const beside = element.closest("[aria-hidden=true]")?.parentElement ?? element;
    return element.getAnimations().length === 0 ? [(beside.textContent ?? "").trim()] : [];
  });
}

/** What the line shows in this frame: each text and dot, how visible, and overlapping layers. */
function read() {
  const place = document.querySelector("[data-place]")!;
  // `clause` names the clause whose place holds the words, or is null beside the sentence.
  const texts: { text: string; opacity: number; left: number; clause: string | null }[] = [];
  let ink = 0;
  for (const element of place.querySelectorAll("*")) {
    const own = [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent ?? "")
      .join("")
      .trim();
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const filled = style.backgroundColor !== "rgba(0, 0, 0, 0)" && box.width > 0 && box.width <= 24;
    if (own === "" && !filled) continue;
    // Measuring candidates, words only a screen reader hears, and words a closing place cut off
    // are not on the line.
    if (style.visibility === "hidden" || box.width <= 1 || box.height <= 1) continue;
    if (shownWidth(element, box, place) <= 1) continue;
    const opacity = seen(element);
    ink = Math.max(ink, opacity);
    if (own !== "")
      texts.push({
        text: own,
        opacity,
        left: Math.round(box.left),
        clause:
          element.closest('[data-place]:not([data-place=""])')?.getAttribute("data-place") ?? null,
      });
  }
  // Two contents of one place on screen at once.
  let overlap = 0;
  const presences = new Set(
    [...place.querySelectorAll("[data-layer]")].map((layer) => layer.parentElement),
  );
  for (const presence of presences) {
    const shown = [...(presence?.children ?? [])].filter(
      (layer) =>
        layer.hasAttribute("data-layer") &&
        (layer.textContent ?? "").trim() !== "" &&
        seen(layer) > 0.05,
    );
    overlap = Math.max(overlap, shown.length);
  }
  // Animations a script started that ended and still hold the line, past CSS ones such as the sweep.
  const held = place
    .getAnimations({ subtree: true })
    .filter(
      (animation) =>
        animation.playState === "finished" &&
        !("animationName" in animation) &&
        !("transitionProperty" in animation),
    )
    .map((animation) => {
      const effect = animation.effect as KeyframeEffect | null;
      const target = effect?.target ?? null;
      const name =
        target === null
          ? "none"
          : `${target.tagName.toLowerCase()}${[...target.attributes].map((each) => `[${each.name}]`).join("")}`;
      const moves = [
        ...new Set(
          effect
            ?.getKeyframes()
            .flatMap((frame) =>
              Object.keys(frame).filter(
                (key) => !["offset", "easing", "composite", "computedOffset"].includes(key),
              ),
            ) ?? [],
        ),
      ];
      return `${name}:${moves.join("+")}`;
    });
  // The clauses' places open on the line, more than a pixel wide, with words in them or not.
  const places = [...place.querySelectorAll('[data-place]:not([data-place=""])')].flatMap(
    (clause) => {
      const box = clause.getBoundingClientRect();
      if (getComputedStyle(clause).visibility === "hidden" || box.height <= 1) return [];
      if (shownWidth(clause, box, place) <= 1) return [];
      return [clause.getAttribute("data-place") ?? ""];
    },
  );
  return { ink, texts, places, overlap, stalled: stalledOf(place), held, dot: dotOf(place) };
}

(globalThis as { __line?: unknown }).__line = {
  scenes: Object.fromEntries(
    Object.entries(SCENES).map(([name, scene]) => [
      name,
      {
        steps: scene.steps.map(([ms]) => ms),
        watchMs: scene.watchMs,
        settlesBy: scene.settlesBy,
        fleeting: scene.fleeting,
        tones: scene.tones,
      },
    ]),
  ),
  show,
  clear() {
    render(none, 640);
  },
  /** Hears the end of every move `frames` frames late from now on. */
  late(frames: number) {
    lateFrames = frames;
  },
  tick: advance,
  frame,
  rooms: roomsOf(render),
};
