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
  applyPage,
  PAGE_ITEMS,
} from "../../src/features/conversation/model/window";
import { Conversation } from "../../src/features/conversation/view/Conversation";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { TurnSummariesProvider } from "../../src/features/conversation/view/TurnSummariesProvider";

const PAGES = 8;
/** How long the session host takes to answer a page. */
const ANSWER_MS = 40;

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

/**
 * Reads of the page before the window's first item. Each loads a moment after the list asks, as
 * the controller does, until a check holds them: a held read waits until the check fails it, as a
 * read the session host never answers ends in `request_timeout`, and the controller keeps that
 * failure with the item the read started before (pli_f95bf0dc).
 */
interface EarlierReads {
  readonly load: () => void;
  readonly hold: () => void;
  /** Whether a held read waits. */
  readonly asked: () => boolean;
  /** Fails the held read; returns whether one waited. */
  readonly fail: () => boolean;
}

function earlierReads(): EarlierReads {
  let held = false;
  let waiting: string | null = null;
  return {
    load: () => {
      const state = useConversationStore.getState();
      const first = state.window.items[0];
      if (!state.window.hasEarlier || state.loadingEarlier || first === undefined) return;
      useConversationStore.setState({ loadingEarlier: true });
      if (held) waiting = first.itemId;
      else loadEarlier(first.itemId);
    },
    hold: () => {
      held = true;
    },
    asked: () => waiting !== null,
    fail: () => {
      const before = waiting;
      waiting = null;
      if (before === null) return false;
      useConversationStore.setState({
        loadingEarlier: false,
        earlierFailure: { before, code: "request_timeout" },
      });
      return true;
    },
  };
}

/** Lands the page before the item `first`, a moment later, as the controller does. */
function loadEarlier(first: string): void {
  const start = Number(first.slice(1));
  setTimeout(() => {
    const from = Math.max(0, start - PAGE_ITEMS);
    useConversationStore.setState({
      window: applyPage(
        useConversationStore.getState().window,
        { items: range(from, start), hasEarlier: from > 0, hasLater: false },
        "before",
      ),
      loadingEarlier: false,
    });
  }, ANSWER_MS);
}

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
 * When later pages are answered: a moment after the list asks, as the session host does, or, once
 * a check holds them, only when it lands the one waiting, so the check chooses the moment a page
 * lands below the reader.
 */
interface Answers {
  readonly answer: (land: () => void) => void;
  readonly hold: () => void;
  readonly asked: () => boolean;
  readonly land: () => boolean;
  /** How many later pages have landed in the window so far. */
  readonly landed: () => number;
}

function answers(): Answers {
  let held = false;
  let waiting: (() => void) | null = null;
  let landed = 0;
  const landing = (land: () => void) => () => {
    landed += 1;
    land();
  };
  return {
    answer: (land) => {
      if (held) waiting = landing(land);
      else setTimeout(landing(land), ANSWER_MS);
    },
    hold: () => {
      held = true;
    },
    asked: () => waiting !== null,
    land: () => {
      held = false;
      const next = waiting;
      waiting = null;
      next?.();
      return next !== null;
    },
    landed: () => landed,
  };
}

/**
 * Loads the page after the window's last item when `answers` answers, as the controller does: the
 * conversation's items up to `total`, then the working agent's replies as they stand.
 */
function laterOf(
  total: number,
  replies: ReadonlyMap<number, ConversationItem>,
  later: Answers,
): () => void {
  return () => {
    const state = useConversationStore.getState();
    const last = state.window.items.at(-1);
    if (!state.window.hasLater || state.loadingLater || last === undefined) return;
    useConversationStore.setState({ loadingLater: true });
    const from = Number(last.itemId.slice(1)) + 1;
    later.answer(() => {
      const newest = total + replies.size;
      const to = Math.min(newest, from + PAGE_ITEMS);
      const items = Array.from({ length: to - from }, (_, index) => {
        const position = from + index;
        return position < total ? item(position) : replies.get(position);
      }).filter((shown) => shown !== undefined);
      useConversationStore.setState({
        window: applyPage(
          useConversationStore.getState().window,
          { items, hasEarlier: true, hasLater: to < newest },
          "after",
        ),
        loadingLater: false,
      });
    });
  };
}

/**
 * Shows the conversation's newest page at its live end, the window's full height. Returns the
 * working agent's next delta, the item the window ends at, which moves on as a later page lands,
 * and the hold on later pages: `holdLater` keeps the next one the list asks for, `laterAsked` says
 * whether one waits, and `landLater` lands it at once and says whether one waited. `holdEarlier`,
 * `earlierAsked`, and `failEarlier` do the same for earlier pages, failing the read that waits.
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
  });
  const { delta, replies } = work(total);
  const later = answers();
  const reads = earlierReads();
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
                onLoadLater={laterOf(total, replies, later)}
                onJumpToLatest={nothing}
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
  };
}
