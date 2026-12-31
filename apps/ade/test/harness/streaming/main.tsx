// The streaming harness's page (ADE motion, "A reply streams"; ADE performance, "Measurement").
// It mounts the real conversation over the real store and feeds it streamed text the way the
// conversation's controller does, through `DeltaBuffer` and `applyDelta`, so a run covers the
// store, the virtualized list, the pacer, and the Markdown renderer. Only the session host is
// missing. `scripts/measure-streaming.mjs` drives it in WebKit and reads `__harness`.
//
// It lives outside `src`, as the catalog does, and reaches the conversation's internals on
// purpose: the app's own bundle never includes it.
import type { ConversationItem } from "@lervo/session-host-contract";
import { createRoot } from "react-dom/client";
import { createIntl, RawIntlProvider } from "react-intl";

import "../../../src/app/global.css";
import { startMotionsOnTheirFrame } from "@lervo/ui";
import "@lervo/ui/motion.css";
import { DeltaBuffer } from "../../../src/features/conversation/model/deltas";
import { useConversationStore } from "../../../src/features/conversation/model/store";
import {
  applyAppended,
  applyDelta,
  settled,
} from "../../../src/features/conversation/model/window";
import { Conversation } from "../../../src/features/conversation/view/Conversation";
import { ToolLinesProvider } from "../../../src/features/conversation/view/ToolLinesProvider";
import { defaultLocale, messagesFor } from "../../../src/i18n/catalog";
import { type Adapters, AdaptersProvider } from "../../../src/ports";
import { noPageScrolls } from "../page-scrolls";
import { type Piece, pieces, reply } from "./reply";

const FRAME_MS = 1000 / 60;
/** A frame counts as dropped past one and a half intervals, as the interface harness counts. */
const DROPPED_MS = 1.5 * FRAME_MS;
const LOG = '[role="log"]';

type Report = Record<string, number | string>;

function quantile(samples: readonly number[], q: number): number {
  if (samples.length === 0) return Number.NaN;
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? Number.NaN;
}

function rounded(value: number): number {
  return Math.round(value * 100) / 100;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));

/** Streamed text reaches the store once per frame, as the conversation's controller applies it. */
const deltas = new DeltaBuffer(
  (pending, arrived) => {
    let window = useConversationStore.getState().window;
    for (const [itemId, text] of pending) window = applyDelta(window, itemId, text);
    useConversationStore.setState({ window, grownAt: Object.fromEntries(arrived) });
  },
  (run) => requestAnimationFrame(run),
);

function agentMessage(index: number, text: string): ConversationItem {
  return {
    kind: "agent_message",
    itemId: `item_reply_${index}`,
    createdAtMs: index + 1,
    state: "streaming",
    text,
  };
}

/** Shows a conversation of one user message and `texts.length` streaming replies. */
function show(texts: readonly string[]): string[] {
  const replies = texts.map((text, index) => agentMessage(index, text));
  useConversationStore.setState({
    sessionId: "ses_harness",
    window: {
      items: [
        {
          kind: "user_message",
          itemId: "item_user",
          createdAtMs: 0,
          state: "complete",
          text: "Stream now",
        },
        ...replies,
      ],
      hasEarlier: false,
      hasLater: false,
    },
    arrived: new Set(),
    grownAt: {},
  });
  return replies.map((item) => item.itemId);
}

/** Ends the streaming items, as `conversation.appended` does with their complete copies. */
function complete(): void {
  deltas.release();
  const window = useConversationStore.getState().window;
  const done = settled(window)
    .items.filter((item) => item.state === "streaming")
    .map((item) => ({ ...item, state: "complete" as const }));
  useConversationStore.setState({ window: applyAppended(window, done), grownAt: {} });
}

/** Sends `cut` to `itemId` on its schedule and resolves after the last piece. */
function send(itemId: string, cut: readonly Piece[]): Promise<void> {
  return new Promise((resolve) => {
    const started = performance.now();
    let due = 0;
    let index = 0;
    const step = () => {
      const piece = cut[index];
      if (piece === undefined) return resolve();
      deltas.add(itemId, piece.text);
      index += 1;
      due += cut[index]?.afterMs ?? 0;
      setTimeout(step, Math.max(0, started + due - performance.now()));
    };
    step();
  });
}

/** What the frames between a start and a stop measured. */
interface Frames {
  readonly intervals: number[];
  readonly work: number[];
}

/**
 * Measures every frame from now until the returned function is called: the interval since the
 * frame before, and the main thread's work for the frame. The work runs from the frame's start
 * to the second task posted from it, which the page reaches only after the frame's animation
 * callbacks, its style, layout, and paint, and the render React queued from those callbacks.
 */
function frames(): () => Frames {
  const intervals: number[] = [];
  const work: number[] = [];
  let running = true;
  let previous = performance.now();
  let began = 0;
  let hops = 0;
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    hops += 1;
    if (hops === 1) channel.port2.postMessage(null);
    else work.push(performance.now() - began);
  };
  const tick = (now: number) => {
    if (!running) return;
    intervals.push(now - previous);
    previous = now;
    began = now;
    hops = 0;
    channel.port2.postMessage(null);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame((now) => {
    previous = now;
    requestAnimationFrame(tick);
  });
  return () => {
    running = false;
    return { intervals, work };
  };
}

function frameReport({ intervals, work }: Frames): Report {
  return {
    frames: intervals.length,
    frameP50Ms: rounded(quantile(intervals, 0.5)),
    frameP95Ms: rounded(quantile(intervals, 0.95)),
    frameP99Ms: rounded(quantile(intervals, 0.99)),
    frameMaxMs: rounded(Math.max(...intervals)),
    droppedFrames: intervals.filter((interval) => interval > DROPPED_MS).length,
    // Refreshes that passed without a frame: an interval of three refreshes missed two.
    missedRefreshes: intervals.reduce(
      (missed, interval) => missed + Math.max(0, Math.round(interval / FRAME_MS) - 1),
      0,
    ),
    workP50Ms: rounded(quantile(work, 0.5)),
    workP95Ms: rounded(quantile(work, 0.95)),
    workP99Ms: rounded(quantile(work, 0.99)),
    workMaxMs: rounded(Math.max(...work)),
    workOverFrame: work.filter((duration) => duration > FRAME_MS).length,
  };
}

/** A short text of what the log shows, so two runs can be told to have drawn the same reply. */
function drawn(): string {
  const text = document.querySelector(LOG)?.textContent ?? "";
  let hash = 0;
  for (let index = 0; index < text.length; index += 1)
    hash = (Math.imul(hash, 31) + text.charCodeAt(index)) >>> 0;
  return `${text.length}:${hash.toString(16)}`;
}

/**
 * Streams the long reply into `streams` agents at once and reports the frames from the first
 * piece until the replies are complete and at rest.
 */
async function run(streams: number): Promise<Report> {
  const itemIds = show(Array.from({ length: streams }, () => ""));
  await sleep(500);
  const started = performance.now();
  const stop = frames();
  await Promise.all(itemIds.map((itemId, index) => send(itemId, pieces(reply, 7 + index * 101))));
  const streamed = performance.now();
  // The pacer shows the last text within its pace; then the items complete.
  await sleep(200);
  complete();
  await sleep(300);
  const measured = stop();
  return {
    streams,
    characters: reply.length,
    streamMs: rounded(streamed - started),
    measuredMs: rounded(performance.now() - started),
    ...frameReport(measured),
    drawn: drawn(),
  };
}

/** The frames of a conversation at rest: what the clock and the display alone measure. */
async function idle(): Promise<Report> {
  show([reply]);
  await sleep(500);
  const stop = frames();
  await sleep(3000);
  return frameReport(stop());
}

/** The provider's stamps, in milliseconds since the epoch, in a streamed text. */
function stamps(text: string): number[] {
  return [...text.matchAll(/t(\d{16}) streamed/gu)].map((match) => Number(match[1]) / 1000);
}

/**
 * The interface harness's `streaming` scenario without the session host: a thousand stamped lines,
 * one every 2 ms, as the scripted provider writes them. It reports how long the newest text on screen
 * trailed its arrival at the page, which the pace bounds.
 */
async function trail(): Promise<Report> {
  const [itemId] = show([""]);
  if (itemId === undefined) throw new Error("harness_no_item");
  const log = document.querySelector<HTMLElement>(LOG);
  if (log === null) throw new Error("harness_no_log");
  await sleep(500);
  const started = performance.now();
  let lines = 0;
  let sending = true;
  const emit = () => {
    const elapsed = performance.now() - started;
    // A timer fires no faster than every few milliseconds, so each tick sends the lines due.
    for (const due = Math.min(1000, Math.floor(elapsed / 2) + 1); lines < due; lines += 1) {
      const stamp = Math.round((performance.timeOrigin + performance.now()) * 1000);
      deltas.add(itemId, `t${String(stamp).padStart(16, "0")} streamed text for the interface\n`);
    }
    if (lines < 1000) setTimeout(emit, 2);
    else sending = false;
  };
  emit();
  const stop = frames();
  const trails: number[] = [];
  let newest = 0;
  let idleSince = performance.now();
  while (sending || performance.now() - idleSince < 500) {
    const painted = await nextFrame();
    const stamp = stamps(log.textContent ?? "").at(-1);
    if (stamp === undefined || stamp <= newest) continue;
    newest = stamp;
    idleSince = performance.now();
    trails.push(performance.timeOrigin + painted - stamp);
  }
  const measured = stop();
  complete();
  return {
    lines,
    linesShown: stamps(log.textContent ?? "").length,
    trailP50Ms: rounded(quantile(trails, 0.5)),
    trailP95Ms: rounded(quantile(trails, 0.95)),
    trailMaxMs: rounded(Math.max(...trails)),
    ...frameReport(measured),
  };
}

const harness = {
  run,
  idle,
  trail,
  /** Shows one streaming reply that already holds `text`, for a capture of that moment. */
  mount: (text: string) => void show([text]),
  /** Streams `text` onto the reply `mount` showed. */
  append: (text: string) => deltas.add("item_reply_0", text),
  complete,
  reply,
};

(globalThis as { __harness?: typeof harness }).__harness = harness;

const container = document.getElementById("root");
if (container === null) throw new Error("harness/streaming/index.html has no #root element.");
document.documentElement.dataset.material = "opaque";
document.documentElement.dataset.theme =
  new URLSearchParams(location.search).get("theme") ?? "light";

const intl = createIntl({
  locale: defaultLocale,
  defaultLocale,
  messages: messagesFor(defaultLocale),
});
const conversation = {};
const nothing = () => undefined;
const ADAPTERS = {
  viewMoves: { record: nothing, jumpShown: nothing },
  pageScrolls: noPageScrolls,
  lateLines: { record: nothing },
} satisfies Partial<Adapters> as unknown as Adapters;

startMotionsOnTheirFrame(document);
createRoot(container).render(
  <RawIntlProvider value={intl}>
    <AdaptersProvider value={ADAPTERS}>
      <ToolLinesProvider conversation={conversation}>
        <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          <Conversation
            onLoadEarlier={nothing}
            onRetryEarlier={nothing}
            onLoadLater={nothing}
            onLiveEnd={nothing}
            onJumpToLatest={() => Promise.resolve(true)}
            dock={() => null}
          />
        </div>
      </ToolLinesProvider>
    </AdaptersProvider>
  </RawIntlProvider>,
);
