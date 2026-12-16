// The session host's answers to the layout harness's long conversation (`earlier.tsx`): the page
// before the window's first item, the page after its last, and the newest page a jump asks for,
// each a moment after the list asks, or, once a check holds them, when the check lands or fails
// the one waiting.
import type { ConversationItem } from "@lervo/session-host-contract";

import { useConversationStore } from "../../src/features/conversation/model/store";
import {
  applyReaderAtLiveEnd,
  applyPage,
  emptyWindow,
  PAGE_ITEMS,
} from "../../src/features/conversation/model/window";

/** How long the session host takes to answer a page. */
const ANSWER_MS = 40;

/** The conversation's item at a position, as the session host keeps it, if it has arrived. */
export type At = (position: number) => ConversationItem | undefined;

/** The items from `from` up to `to` that have arrived. */
const shownFrom = (at: At, from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => at(from + index)).filter(
    (shown) => shown !== undefined,
  );

/**
 * Reads of the page before the window's first item. Each loads a moment after the list asks, as
 * the controller does, until a check holds them: a held read waits until the check fails it, as a
 * read the session host never answers ends in `request_timeout`, and the controller keeps that
 * failure with the item the read started before (pli_f95bf0dc).
 */
export interface EarlierReads {
  readonly load: () => void;
  readonly hold: () => void;
  /** Whether a held read waits. */
  readonly asked: () => boolean;
  /** Fails the held read; returns whether one waited. */
  readonly fail: () => boolean;
}

export function earlierReads(at: At): EarlierReads {
  let held = false;
  let waiting: string | null = null;
  return {
    load: () => {
      const state = useConversationStore.getState();
      const first = state.window.items[0];
      if (!state.window.hasEarlier || state.loadingEarlier || first === undefined) return;
      useConversationStore.setState({ loadingEarlier: true });
      if (held) waiting = first.itemId;
      else loadEarlier(first.itemId, at);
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
function loadEarlier(first: string, at: At): void {
  const start = Number(first.slice(1));
  setTimeout(() => {
    const from = Math.max(0, start - PAGE_ITEMS);
    useConversationStore.setState({
      window: applyPage(
        useConversationStore.getState().window,
        { items: shownFrom(at, from, start), hasEarlier: from > 0, hasLater: false },
        "before",
        first,
      ),
      loadingEarlier: false,
    });
  }, ANSWER_MS);
}

/**
 * When later pages are answered: a moment after the list asks, as the session host does, or, once
 * a check holds them, only when it lands or fails the one waiting, so the check chooses the moment
 * a page lands below the reader, or that the read ends in `request_timeout`.
 */
export interface Answers {
  readonly answer: (land: () => void, fail?: () => void) => void;
  readonly hold: () => void;
  readonly asked: () => boolean;
  readonly land: () => boolean;
  /** Fails the read that waits; returns whether one waited. */
  readonly fail: () => boolean;
  /** How many later pages have landed in the window so far. */
  readonly landed: () => number;
}

export function answers(): Answers {
  let held = false;
  let waiting: (() => void) | null = null;
  let failing: (() => void) | null = null;
  let landed = 0;
  const landing = (land: () => void) => () => {
    landed += 1;
    land();
  };
  return {
    answer: (land, fail) => {
      if (!held) {
        setTimeout(landing(land), ANSWER_MS);
        return;
      }
      waiting = landing(land);
      failing = fail ?? null;
    },
    hold: () => {
      held = true;
    },
    asked: () => waiting !== null,
    land: () => {
      held = false;
      const next = waiting;
      waiting = null;
      failing = null;
      next?.();
      return next !== null;
    },
    fail: () => {
      held = false;
      const next = failing;
      waiting = null;
      failing = null;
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
export function laterOf(at: At, newest: () => number, later: Answers): () => void {
  return () => {
    const state = useConversationStore.getState();
    const last = state.window.items.at(-1);
    if (!state.window.hasLater || state.loadingLater || last === undefined) return;
    useConversationStore.setState({ loadingLater: true });
    const from = Number(last.itemId.slice(1)) + 1;
    later.answer(() => {
      const to = Math.min(newest(), from + PAGE_ITEMS);
      const items = shownFrom(at, from, to);
      useConversationStore.setState({
        window: applyPage(
          useConversationStore.getState().window,
          { items, hasEarlier: true, hasLater: to < newest() },
          "after",
          last.itemId,
        ),
        loadingLater: false,
      });
    });
  };
}

/**
 * Replaces the window with the newest page when `latest` answers, as the controller's `showLatest`
 * does for "Jump to latest": the jump moves the view before that page commits, and the view goes to
 * the end in the commit that shows it. A read the check fails keeps `request_timeout` with the item
 * the window ended at, and resolves that the window did not reach the live end.
 */
export function latestOf(at: At, newest: () => number, latest: Answers): () => Promise<boolean> {
  return () => {
    const { window } = useConversationStore.getState();
    const last = window.items.at(-1);
    if (!window.hasLater || last === undefined) return Promise.resolve(true);
    useConversationStore.setState({ latestFailure: null });
    return new Promise((shown) => {
      latest.answer(
        () => {
          const to = newest();
          const items = shownFrom(at, to - PAGE_ITEMS, to);
          useConversationStore.setState({
            window: applyPage(emptyWindow, { items, hasEarlier: true, hasLater: false }, "latest"),
          });
          shown(true);
        },
        () => {
          useConversationStore.setState({
            latestFailure: { after: last.itemId, code: "request_timeout" },
          });
          shown(false);
        },
      );
    });
  };
}

/** Where the reader stands, as the controller hears it. */
export function liveEnd(live: boolean): void {
  const { window } = useConversationStore.getState();
  useConversationStore.setState({ window: applyReaderAtLiveEnd(window, live) });
}
