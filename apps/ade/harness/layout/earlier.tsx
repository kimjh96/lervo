// The layout harness's long conversation, read back through its earlier pages (ADE motion,
// "Following the stream"; pli_8ba71878, pli_293eb314). It mounts the real `Conversation` over the
// real store with the newest page of a conversation eight pages long, of replies, messages, and tool
// lines of many heights, with a notice no later item ends and a turn longer than a page, and loads each earlier page and each turn's summary a moment after the list
// asks, as the session host and the core answer. Eight pages pass the window's bound, so reading
// back drops the newest pages, and an agent keeps working at the live end the whole time: its reply
// grows by a few words each frame, as the session host streams it, and its items keep arriving.
// `scripts/layout-earlier.mjs` scrolls up through the pages and back down through the later pages
// the bound dropped, to the live end, and reads, in every frame, whether the row the reader holds
// moved by anything but the scroll.
import type { ConversationItem, TurnSummary } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { useConversationStore } from "../../src/features/conversation/model/store";
import {
  applyAppended,
  applyDelta,
  PAGE_ITEMS,
} from "../../src/features/conversation/model/window";
import { Conversation } from "../../src/features/conversation/view/Conversation";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { TurnSummariesProvider } from "../../src/features/conversation/view/TurnSummariesProvider";
import { answers, earlierReads, laterOf, latestOf } from "./earlier-pages";

const PAGES = 8;

const sentence = "The change reads the limit from the configuration and keeps the old default.";

/**
 * Where the line that the repository has no work records stands. Only a newer such line ends it,
 * and none comes, so a later page never decides it (Bora on #1678).
 */
const INACTIVE_AT = 3 * PAGE_ITEMS + 10;
/** A turn longer than a page: the owner writes nothing from its start to its end. */
const LONG_TURN = { from: 4 * PAGE_ITEMS, to: 5 * PAGE_ITEMS + 40 };

/** The conversation's `position`th item: a mix of heights, the same on every run. */
function item(position: number): ConversationItem {
  const id = String(position);
  const kind = position % 7;
  if (position === INACTIVE_AT)
    return {
      kind: "lervo_notice",
      itemId: `n${id}`,
      createdAtMs: position,
      state: "complete",
      code: "work_inactive",
      parameters: {},
    };
  if (kind === 0 && !(position > LONG_TURN.from && position < LONG_TURN.to))
    return {
      kind: "user_message",
      itemId: `u${id}`,
      createdAtMs: position,
      state: "complete",
      text: `Check the login limit in step ${id}.`,
    };
  if (kind === 3 || kind === 5)
    return {
      kind: "tool_activity",
      itemId: `t${id}`,
      createdAtMs: position,
      state: "complete",
      tool: {
        name: "Edit",
        status: "succeeded",
        calls: 1,
        detail: {
          subject: { kind: "path", text: `src/login-${id}.ts` },
          counts: { added: 1, removed: 1 },
          preview: {
            format: "diff",
            lines: [
              "@@ -3,1 +3,1 @@",
              "-export const maximum = 64;",
              "+export const maximum = 1024;",
            ],
            omittedLines: 0,
            omittedAt: 0,
          },
        },
      },
    };
  return {
    kind: "agent_message",
    itemId: `a${id}`,
    createdAtMs: position,
    state: "complete",
    text: Array.from({ length: 1 + ((position * 5) % 9) }, () => sentence).join(
      position % 2 === 0 ? " " : "\n\n",
    ),
  };
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => item(from + index));

const LINES = {};
const nothing = () => undefined;

/** An ordinary turn's summary, which shows as the line under the turn's last item. */
const SUMMARY: TurnSummary = {
  given: { documents: 0 },
  searched: { documents: 0, paths: [] },
  cited: 0,
  outcome: { repositoryChanged: false, completion: "allowed" },
};

/**
 * How long the core takes to answer a turn's summary: long after its line mounts, as a core busy
 * with other reads does (r24: 50 to 514 s), so answers land while the reader scrolls past their
 * rows, below the reader as well as above.
 */
const SUMMARY_MS = 1500;
/** What the core answers for a turn, by its start: a summary, nothing recorded, or a failure. */
const ANSWERS = ["summary", "none", "failed"] as const;

/**
 * Answers a page's turn summaries late, as a busy core does, with every kind of answer the line
 * takes in place: a summary, `null`, and a failure, which fails the whole request it came in. A
 * line that reserved, gave back, or wrapped its room for one of them changed a row below the
 * reader mid-scroll, and the list wrote their scroll to keep their place (a held row 5 of 1,322
 * steps off with a late `null`; pli_4bf6ab12).
 */
const summarize = (windows: readonly { readonly startedAtMs: number }[]) =>
  new Promise<(TurnSummary | null)[]>((answer, fail) =>
    setTimeout(() => {
      const kindOf = (window: { readonly startedAtMs: number }) =>
        ANSWERS[window.startedAtMs % ANSWERS.length];
      if (windows[0] !== undefined && kindOf(windows[0]) === "failed")
        fail(new Error("turn.summary timed out"));
      else answer(windows.map((window) => (kindOf(window) === "summary" ? SUMMARY : null)));
    }, SUMMARY_MS),
  );

/** How often the working agent's reply grows, the session host's delta pace. */
const STREAM_MS = 50;
/** How many of those deltas pass before the working agent's next item arrives. */
const DELTAS_PER_ITEM = 20;

/** The working agent at the live end: its next delta, and its replies as the session host keeps them. */
interface Work {
  readonly delta: () => void;
  readonly replies: ReadonlyMap<number, ConversationItem>;
}

/**
 * Keeps an agent working at the live end, as the controller applies it: each delta extends its
 * reply, and every `DELTAS_PER_ITEM` deltas a new reply starts after it. The window takes neither
 * while it ends before the live end; the replies stay with the session host, which hands them back
 * with the later pages. Returns the delta, so a check can deliver one in the same moment the reader
 * turns the wheel.
 */
function work(from: number): Work {
  let next = from;
  let deltas = 0;
  const replies = new Map<number, ConversationItem>();
  const streaming = (position: number): ConversationItem => ({
    kind: "agent_message",
    itemId: `a${String(position)}`,
    createdAtMs: position,
    state: "streaming",
    text: "",
  });
  const arrive = () => {
    replies.set(next, streaming(next));
    const { window } = useConversationStore.getState();
    useConversationStore.setState({ window: applyAppended(window, [streaming(next)]) });
  };
  arrive();
  const delta = () => {
    const { window } = useConversationStore.getState();
    deltas += 1;
    const text = deltas % 4 === 0 ? `${sentence}\n\n` : "The limit ";
    const reply = replies.get(next);
    if (reply?.kind === "agent_message") replies.set(next, { ...reply, text: reply.text + text });
    useConversationStore.setState({
      window: applyDelta(window, `a${String(next)}`, text),
      grownAt: { [`a${String(next)}`]: performance.now() },
    });
    if (deltas % DELTAS_PER_ITEM === 0) {
      next += 1;
      arrive();
    }
  };
  setInterval(delta, STREAM_MS);
  return { delta, replies };
}

/**
 * Shows the conversation's newest page at its live end, the window's full height. Returns the
 * working agent's next delta, the item the window ends at, which moves on as a later page lands,
 * and the hold on later pages: `holdLater` keeps the next one the list asks for, `laterAsked` says
 * whether one waits, and `landLater` lands it at once and says whether one waited. `holdEarlier`,
 * `earlierAsked`, and `failEarlier` do the same for earlier pages, failing the read that waits.
 * `holdLatest`, `latestAsked`, `landLatest`, and `failLatest` do the same for the newest page a jump
 * asks for.
 */
export function earlier(
  root: Root,
  intl: IntlShape,
): {
  delta: () => void;
  windowEnd: () => string | undefined;
  laterLanded: () => number;
  holdsLiveEnd: () => boolean;
  holdLater: () => void;
  laterAsked: () => boolean;
  landLater: () => boolean;
  holdEarlier: () => void;
  earlierAsked: () => boolean;
  failEarlier: () => boolean;
  holdLatest: () => void;
  latestAsked: () => boolean;
  landLatest: () => boolean;
  failLatest: () => boolean;
} {
  const total = PAGES * PAGE_ITEMS;
  useConversationStore.setState({
    sessionId: "ses_earlier",
    window: { items: range(total - PAGE_ITEMS, total), hasEarlier: true, hasLater: false },
    arrived: new Set(),
    grownAt: {},
    loadingEarlier: false,
    loadingLater: false,
    earlierFailure: null,
    latestFailure: null,
  });
  const { delta, replies } = work(total);
  const at = (position: number) => (position < total ? item(position) : replies.get(position));
  const newest = () => total + replies.size;
  const later = answers();
  const latest = answers();
  const reads = earlierReads(at);
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <ToolLinesProvider conversation={LINES}>
          <TurnSummariesProvider conversation={LINES} summarize={summarize}>
            <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
              {/* The agent works the whole scene, as the app passes `turnOpen={working}`. */}
              <Conversation
                turnOpen
                onLoadEarlier={reads.load}
                onRetryEarlier={nothing}
                onLoadLater={laterOf(at, newest, later)}
                onJumpToLatest={latestOf(at, newest, latest)}
                dock={() => null}
              />
            </div>
          </TurnSummariesProvider>
        </ToolLinesProvider>
      </RawIntlProvider>,
    );
  });
  return {
    delta,
    windowEnd: () => useConversationStore.getState().window.items.at(-1)?.itemId,
    laterLanded: later.landed,
    holdsLiveEnd: () => !useConversationStore.getState().window.hasLater,
    holdLater: later.hold,
    laterAsked: later.asked,
    landLater: () => flushSync(later.land),
    holdEarlier: reads.hold,
    earlierAsked: reads.asked,
    failEarlier: () => flushSync(reads.fail),
    holdLatest: latest.hold,
    latestAsked: latest.asked,
    landLatest: () => flushSync(latest.land),
    failLatest: () => flushSync(latest.fail),
  };
}
