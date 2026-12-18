// The interface harness (ADE performance, "Measurement"; roadmap S1.6b). The shell injects a
// scenario only when the harness starts it, and the composition root loads this module only then,
// so it adds nothing to the start screen. It drives the app through the DOM, as a person would,
// and never through a store, so it measures what a person waits for.

import { captureScenes } from "./capture";
import { onceHiddenFor } from "../visibility";
import { chunkRestart } from "./chunk-restart";
import { dragBusy } from "./drag-busy";
import { earlierHeld } from "./earlier-held";
import { earlierPages, pageKeys } from "./earlier";
import { longConversation } from "./layout";
import { openFailure } from "./open-failure";
import { pastEnd } from "./past-end";
import {
  LOG,
  nextPaint,
  openWorkspace,
  quantile,
  replyField,
  type Report,
  rounded,
  startScreen,
  type,
  waitFor,
} from "./page";
import { roomWatch } from "./room-watch";
import { watchStartup } from "./startup";
import { streamingBelow, streamingNearEnd } from "./streaming-below";

/** The session host's messages, as the composition root's client delivers them. */
interface HostMessages {
  onMessage(listener: (message: { kind: string } & Record<string, unknown>) => void): () => void;
}

const SAMPLE_LIMIT = 2000;

/** The provider's wall-clock stamps, in milliseconds, in a streamed text. */
function stamps(text: string): number[] {
  return [...text.matchAll(/t(\d{16}) streamed/gu)].map((match) => Number(match[1]) / 1000);
}

/** When the page's own steps happened, from navigation: the `lervo:` marks and its scripts. */
function startupPhases(): string {
  const navigation = performance.getEntriesByType("navigation")[0] as
    PerformanceNavigationTiming | undefined;
  const phases: [string, number][] = [];
  if (navigation !== undefined)
    phases.push(
      ["document", navigation.responseEnd],
      ["DOM interactive", navigation.domInteractive],
      ["DOM content loaded", navigation.domContentLoadedEventEnd],
    );
  for (const script of performance.getEntriesByType("resource") as PerformanceResourceTiming[])
    if (script.name.endsWith(".js"))
      phases.push([`${script.name.split("/").at(-1) ?? "script"} loaded`, script.responseEnd]);
  for (const mark of performance.getEntriesByType("mark"))
    if (mark.name.startsWith("lervo:")) phases.push([mark.name.slice(6), mark.startTime]);
  return phases
    .sort((left, right) => left[1] - right[1])
    .map(([phase, at]) => `${phase}@${Math.round(at)}`)
    .join(" ");
}

async function coldStart(): Promise<Report> {
  // The page's clock starts at navigation; the harness adds the time from launch to navigation,
  // split at the moment the shell's `main` began.
  const painted = await startScreen();
  const injected = (globalThis as { __LERVO_MEASURE__?: { mainEpochMs?: number } })
    .__LERVO_MEASURE__;
  return {
    startScreenMs: rounded(painted),
    timeOriginEpochMs: rounded(performance.timeOrigin),
    mainEpochMs: injected?.mainEpochMs ?? Number.NaN,
    phases: startupPhases(),
  };
}

const IDLE_SETTLE_MS = 5_000;
const IDLE_OBSERVE_MS = 10_000;

/**
 * What an idle window shows. `field` is the start screen with its input card focused, as it opens;
 * `unfocused` drops that focus, so no caret blinks; `lone-field` replaces the page with one focused
 * text field, the caret's cost on its own; `lone-field-opaque` does the same in an opaque window,
 * which tells the native material's share apart.
 */
type IdleView = "field" | "unfocused" | "lone-field" | "lone-field-opaque" | "hidden";

async function prepareIdle(view: IdleView): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  if (view === "hidden") await invoke("measure_hide");
  if (view === "unfocused" && document.activeElement instanceof HTMLElement)
    document.activeElement.blur();
  if (view === "lone-field-opaque") {
    await invoke("measure_opaque");
    document.documentElement.dataset.material = "opaque";
  }
  if (view === "lone-field" || view === "lone-field-opaque") {
    const field = document.createElement("textarea");
    document.body.replaceChildren(field);
    field.focus();
  }
}

/**
 * The window left alone. After `IDLE_SETTLE_MS` it counts, for `IDLE_OBSERVE_MS`, what could keep
 * the window drawing: DOM changes, the session host's messages, and, at the end, the animations
 * still running, which motion principle 4 allows only for working status. The driver samples CPU
 * right after this report.
 */
async function idle(view: IdleView, host: HostMessages): Promise<Report> {
  const painted = await startScreen();
  await prepareIdle(view);
  await new Promise((resolve) => setTimeout(resolve, IDLE_SETTLE_MS));
  let changes = 0;
  let messages = 0;
  const observer = new MutationObserver((records) => {
    changes += records.length;
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  const stop = host.onMessage(() => {
    messages += 1;
  });
  await new Promise((resolve) => setTimeout(resolve, IDLE_OBSERVE_MS));
  observer.disconnect();
  stop();
  const running = document
    .getAnimations()
    .filter((animation) => animation.playState === "running")
    .map((animation) =>
      animation instanceof CSSAnimation ? animation.animationName : "script animation",
    );
  return {
    startScreenMs: rounded(painted),
    focused: document.activeElement?.tagName.toLowerCase() ?? "none",
    // A window in the background stops its caret, so idle figures compare only with focus.
    windowFocused: document.hasFocus(),
    domChangesIn10s: changes,
    hostMessagesIn10s: messages,
    runningAnimations: running.length,
    runningAnimationNames: running.join(", "),
  };
}

/** Opens the 100,000-item conversation, then scrolls it toward its oldest items. */
async function conversation(): Promise<Report> {
  await startScreen();
  const opened = performance.now();
  await openWorkspace("Design the desktop app");
  const log = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(LOG);
    return found !== null && found.querySelectorAll("[data-index]").length > 0 ? found : null;
  });
  // The list stays hidden until its measured height settles at its end, so the conversation
  // first shows in the frame after its list is placed. An observer sees the placing as it
  // happens, where polling each frame would read up to a frame late.
  await new Promise<void>((resolve) => {
    if (log.querySelector("[data-placed]") !== null) return resolve();
    const observer = new MutationObserver(() => {
      if (log.querySelector("[data-placed]") === null) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(log, { attributes: true, attributeFilter: ["data-placed"], subtree: true });
  });
  const firstPaint = (await nextPaint()) - opened;
  // Each step of the open, from the click: the `lervo:conversation-` marks the controller sets.
  const steps = Object.fromEntries(
    performance
      .getEntriesByType("mark")
      .filter((mark) => mark.name.startsWith("lervo:conversation-") && mark.startTime >= opened)
      .map((mark) => [
        mark.name.slice("lervo:conversation-".length),
        rounded(mark.startTime - opened),
      ]),
  );
  const frames: number[] = [];
  let previous = await nextPaint();
  for (let frame = 0; frame < 600; frame += 1) {
    log.scrollTop -= 600;
    const now = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
    frames.push(now - previous);
    previous = now;
  }
  return {
    firstPaintMs: rounded(firstPaint),
    firstPaintSteps: JSON.stringify(steps),
    frames: frames.length,
    frameP50Ms: rounded(quantile(frames, 0.5)),
    frameP95Ms: rounded(quantile(frames, 0.95)),
    frameMaxMs: rounded(Math.max(...frames)),
    framesOver50Ms: frames.filter((duration) => duration > 50).length,
  };
}

/**
 * Asks the streaming provider for a reply and measures, at each frame, how long the newest
 * delta on screen took from the provider's clock to the paint. The provider stamps each delta
 * with the wall clock in microseconds.
 */
async function streaming(host: HostMessages): Promise<Report> {
  // When each delta reached the page, before the store, the render, and the pacer.
  const received: number[] = [];
  const arrivals = new Map<number, number>();
  const stop = host.onMessage((message) => {
    if (message.kind !== "conversation.delta" || typeof message.append !== "string") return;
    const now = performance.timeOrigin + performance.now();
    for (const stamp of stamps(message.append)) {
      received.push(now - stamp);
      arrivals.set(stamp, now);
    }
  });
  await startScreen();
  await openWorkspace("Stream a long reply");
  const field = await replyField();
  field.focus();
  await type(field, "Stream now");
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  const log = await waitFor(() => document.querySelector<HTMLElement>(LOG));
  const samples: number[] = [];
  // How long the newest text on screen trailed its arrival at the page: the pacer's share.
  const trails: number[] = [];
  let newest = 0;
  const deadline = performance.now() + 20_000;
  while (performance.now() < deadline && samples.length < SAMPLE_LIMIT) {
    const painted = await nextPaint();
    const stamp = stamps(log.textContent ?? "").at(-1);
    if (stamp === undefined) continue;
    if (stamp <= newest) {
      if (newest > 0 && performance.now() - painted > 1000) break;
      continue;
    }
    newest = stamp;
    samples.push(performance.timeOrigin + painted - stamp);
    const arrived = arrivals.get(stamp);
    if (arrived !== undefined) trails.push(performance.timeOrigin + painted - arrived);
  }
  stop();
  return {
    deltasReceived: received.length,
    deltaToPageP50Ms: rounded(quantile(received, 0.5)),
    deltaToPageP95Ms: rounded(quantile(received, 0.95)),
    deltasSampled: samples.length,
    deltaToScreenP50Ms: rounded(quantile(samples, 0.5)),
    deltaToScreenP95Ms: rounded(quantile(samples, 0.95)),
    deltaToScreenMaxMs: rounded(Math.max(...samples)),
    trailP95Ms: rounded(quantile(trails, 0.95)),
    trailMaxMs: rounded(Math.max(...trails)),
  };
}

/**
 * Types into the input card and measures each keystroke from its input event to the paint that
 * shows it. Events come from the page, not the operating system, so this is the interface's
 * share of the echo, without the system's input path.
 */
async function keystroke(): Promise<Report> {
  await startScreen();
  await openWorkspace("Stream a long reply");
  const field = await replyField();
  field.focus();
  const echoes: number[] = [];
  const work: number[] = [];
  let text = "";
  for (let key = 0; key < 200; key += 1) {
    text += "abcdefghij"[key % 10] ?? "a";
    const { echoMs, workMs } = await type(field, text);
    echoes.push(echoMs);
    work.push(workMs);
  }
  return {
    keystrokes: echoes.length,
    echoP50Ms: rounded(quantile(echoes, 0.5)),
    echoP95Ms: rounded(quantile(echoes, 0.95)),
    echoMaxMs: rounded(Math.max(...echoes)),
    workP95Ms: rounded(quantile(work, 0.95)),
    workMaxMs: rounded(Math.max(...work)),
  };
}

/**
 * The room a room scene reads, as the shell injected it from `LERVO_ADE_MEASURE_ROOM`: the
 * project's name, a slash, and the room's title. Titles repeat across projects, so a room without
 * its project refuses.
 */
function room(): { project: string; title: string } {
  const named = (globalThis as { __LERVO_MEASURE__?: { room?: string | null } }).__LERVO_MEASURE__
    ?.room;
  if (typeof named !== "string") throw new Error("measure_room_unnamed");
  const slash = named.indexOf("/");
  if (slash <= 0 || slash === named.length - 1) throw new Error("measure_room_project_unnamed");
  return { project: named.slice(0, slash), title: named.slice(slash + 1) };
}

/** Runs a room scene over the named room. */
function inRoom(scene: (title: string, project: string) => Promise<Report>): () => Promise<Report> {
  return () => {
    const { project, title } = room();
    return scene(title, project);
  };
}

const scenarios: Record<string, (host: HostMessages) => Promise<Report>> = {
  "cold-start": coldStart,
  "idle-visible": (host) => idle("field", host),
  "idle-unfocused": (host) => idle("unfocused", host),
  "idle-lone-field": (host) => idle("lone-field", host),
  "idle-lone-field-opaque": (host) => idle("lone-field-opaque", host),
  "idle-hidden": (host) => idle("hidden", host),
  conversation,
  "long-conversation-light": () => longConversation("light"),
  "long-conversation-dark": () => longConversation("dark"),
  "earlier-pages-light": () => earlierPages("light"),
  "earlier-pages-dark": () => earlierPages("dark"),
  "page-keys-light": () => pageKeys("light"),
  "page-keys-dark": () => pageKeys("dark"),
  // The scripted core is held by whoever runs these, so an earlier read fails (earlier-held.ts).
  "earlier-held-light": () => earlierHeld("light"),
  "earlier-held-dark": () => earlierHeld("dark"),
  "streaming-below-light": () => streamingBelow("light"),
  "streaming-below-dark": () => streamingBelow("dark"),
  "streaming-near-end-light": () => streamingNearEnd("light"),
  "streaming-near-end-dark": () => streamingNearEnd("dark"),
  "drag-busy-light": () => dragBusy("light"),
  "drag-busy-dark": () => dragBusy("dark"),
  // The runner serves the scripted core without its provider, from the start or in place of one
  // that showed the conversation, so the open or the reconnect fails (open-failure.ts).
  "open-failure-light": () => openFailure("light", "open-failure-light"),
  "open-failure-dark": () => openFailure("dark", "open-failure-dark"),
  // The last row grows under the reader outside any commit, so the list draws past its end.
  "past-end-light": () => pastEnd("light"),
  "past-end-dark": () => pastEnd("dark"),
  // The same reads over a room of the app's own session host, which they only scroll.
  "room-earlier-pages-light": inRoom((title, project) => earlierPages("light", title, project)),
  "room-earlier-pages-dark": inRoom((title, project) => earlierPages("dark", title, project)),
  "room-page-keys-light": inRoom((title, project) => pageKeys("light", title, project)),
  "room-page-keys-dark": inRoom((title, project) => pageKeys("dark", title, project)),
  "room-watch-light": inRoom((title, project) => roomWatch("light", title, project)),
  "room-watch-dark": inRoom((title, project) => roomWatch("dark", title, project)),
  // Started through LaunchServices by a harness that replaces the program (chunk-restart.ts).
  "chunk-restart-light": () => chunkRestart("light", "chunk-restart-light"),
  "chunk-restart-dark": () => chunkRestart("dark", "chunk-restart-dark"),
  streaming,
  keystroke,
  ...captureScenes,
};

/** The scenarios that hide the window themselves; every other one reads a window a person sees. */
const HIDES_ITSELF: ReadonlySet<string> = new Set(["idle-hidden"]);
/**
 * How long a window that a scenario reads may stay hidden or covered before the scenario stops:
 * longer than the shell takes to show a window it opened hidden, and short of every wait.
 */
const COVERED_MS = 2_000;

/**
 * Fails once the window has stayed hidden or covered for `COVERED_MS`, naming when. WebKit stops a
 * covered window's frames, and every wait here counts its limit in frames, so a covered scenario
 * otherwise never reports (pli_f16e819f: a preview covered by another window from 2 s on).
 */
function whenCovered(): { covered: Promise<never>; stop: () => void } {
  let stop = () => {};
  const covered = new Promise<never>((_, reject) => {
    stop = onceHiddenFor(() => {
      reject(new Error(`measure_window_covered: ${String(Math.round(performance.now()))} ms`));
    }, COVERED_MS);
  });
  return { covered, stop };
}

/**
 * Runs `scenario` and hands its report to the shell, which writes it where the harness reads. A
 * scenario whose window is covered stops with `measure_window_covered`, since nothing it reads
 * then is what a person sees.
 */
export async function runMeasurement(scenario: string, host: HostMessages): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  const run = scenarios[scenario];
  const startup = watchStartup(host);
  const watch = HIDES_ITSELF.has(scenario) ? null : whenCovered();
  let report: Report;
  try {
    report =
      run === undefined
        ? { error: "scenario_unknown" }
        : await Promise.race([run(host), ...(watch === null ? [] : [watch.covered])]);
  } catch (error) {
    report = { error: error instanceof Error ? error.message : "measure_failed" };
  } finally {
    watch?.stop();
  }
  // The store the webview keeps the page's state in, as the shell reads it from the webview, tells
  // a capture whether this window is apart from the user's (`measure.rs`).
  const store = await invoke<string>("measure_store").catch(() => "unread");
  await invoke("measure_report", {
    report: JSON.stringify({ scenario, store, ...startup(), ...report }),
  });
}
