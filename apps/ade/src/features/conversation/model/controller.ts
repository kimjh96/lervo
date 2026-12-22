import type {
  ConversationPageMessage,
  HostMessage,
  ImageMark,
  SentImage,
} from "@lervo/session-host-contract";

import { RequestFailure, type SessionHost } from "../../../ports";
import { forgetArrivals, withoutArrivals } from "../../workspaces/model";
import { type MessageNumbering, newMessageNumber } from "./reply-sending";
import { DeltaBuffer } from "./deltas";
import {
  type ReadPage,
  readEarlier,
  readEarlierAgain,
  readLater,
  readLatest,
} from "./history-reads";
import { appendLive } from "./live-append";
import { checkSentMessage, readSentMessage, readSessionImage } from "./message-reads";
import { openFailed, openStep, type Shown } from "./open-failure";
import { RecentWindows } from "./recent";
import type { ConversationSource } from "./source";
import { FIRST_MESSAGE_ID, standInWindow } from "./stand-in";
import { type ConversationStoreHold, holdConversationStore, useConversationStore } from "./store";
import {
  applyAppended,
  applyDelta,
  applyLatest,
  applyReaderAtLiveEnd,
  applyPage,
  emptyWindow,
  PAGE_ITEMS,
} from "./window";

/** A workspace's session, whose conversation the controller shows. */
export interface SessionTarget {
  readonly workspaceId: string;
  readonly sessionId: string;
  /** The instruction that started the work, shown until the session's own copy arrives. */
  readonly firstMessage?: string;
  /** The images pasted with that instruction, shown with it. */
  readonly firstImages?: readonly ImageMark[];
  /** Whether the session last ran in another mode, so it opens in the native conversation first. */
  readonly reopenNatively?: boolean;
  /**
   * False when the session host reported no running session as the view opened. Such a session
   * opens first rather than attach and be refused, which saves a round trip; opening finds a
   * session that runs after all, so a stale report costs nothing more.
   */
  readonly running?: boolean;
}

/** The windows of conversations closed recently, shared by every controller. */
const recentWindows = new RecentWindows();

/** A reply that failed so reached no provider: the session it was for had ended. */
const NOT_TAKEN: ReadonlySet<string> = new Set(["session_ended", "session_not_found"]);

/** The hold of a controller that has not opened, whose writes land nowhere. */
const NOT_HELD: ConversationStoreHold = {
  holds: () => false,
  set: () => undefined,
  release: () => undefined,
};

/**
 * Shows one workspace's native conversation. It attaches to the session, loads the newest page,
 * and applies live items and frame-bound deltas. When the session is not running, it shows the
 * newest page the session's index holds and opens the session through the core, which resumes
 * the provider's session.
 */
export class ConversationController implements ConversationSource {
  private sessionId: string;
  private readonly unsubscribe: (() => void)[] = [];
  private readonly deltas: DeltaBuffer;
  /** Whether the session's live page has shown, after which no stored page may replace it. */
  private live = false;
  /** What the conversation shows, which names the step a failed open says it could not do. */
  private shown: Shown = "nothing";
  private closed = false;
  /** The open under way, which another reason to open joins instead of running beside it. */
  private opening: Promise<void> | null = null;
  /** Whether a reason to open came while an open ran, so one more runs after it. */
  private openAgain = false;
  /** The newest sequence this session's items reached; an item an attach repeats is not news. */
  private heard = 0;
  /** The store while this conversation is open; a write after another opened lands nowhere. */
  private hold = NOT_HELD;

  constructor(
    private readonly client: SessionHost,
    private readonly target: SessionTarget,
    nextFrame: (run: () => void) => void = (run) => requestAnimationFrame(run),
    private readonly recent: RecentWindows = recentWindows,
  ) {
    this.sessionId = target.sessionId;
    this.deltas = new DeltaBuffer((deltas, arrived) => {
      this.hold.set((current) => {
        let window = current.window;
        for (const [itemId, text] of deltas) window = applyDelta(window, itemId, text);
        return { window, grownAt: Object.fromEntries(arrived) };
      });
    }, nextFrame);
  }

  /**
   * Shows the conversation and attaches to its session. A conversation seen recently shows its
   * last window at once, and the newest page replaces it when it arrives.
   */
  async open(): Promise<void> {
    performance.mark("lervo:conversation-open");
    const first = this.target.firstMessage;
    const recent = first === undefined ? this.recent.get(this.target.sessionId) : undefined;
    // A recent window holds rows the live session sent when it was last open.
    const resumes = recent !== undefined && recent.items.length > 0;
    if (resumes) this.shown = "live";
    this.hold = holdConversationStore();
    this.hold.set({
      sessionId: resumes ? this.target.sessionId : null,
      window:
        first === undefined
          ? (recent ?? emptyWindow)
          : standInWindow(first, Date.now(), this.target.firstImages),
      loadingEarlier: false,
      earlierFailure: null,
      loadingLater: false,
      latestFailure: null,
      arrived: new Set(),
      grownAt: {},
      error: null,
    });
    this.unsubscribe.push(this.client.onMessage((message) => this.receive(message)));
    this.unsubscribe.push(
      this.client.onState((state) => {
        if (state === "connected") void this.load();
      }),
    );
    await this.load();
  }

  close(): void {
    this.closed = true;
    for (const unsubscribe of this.unsubscribe.splice(0)) unsubscribe();
    const state = useConversationStore.getState();
    if (this.live && this.hold.holds() && state.sessionId === this.sessionId)
      this.recent.remember(this.target.sessionId, state.window);
    this.hold.release();
    void this.client
      .send({ kind: "session.detach", sessionId: this.sessionId })
      .catch(() => undefined);
  }

  /**
   * Sends a reply; it resolves once the provider received it and rejects with the failure. A
   * session that ended did not take it, such as one that was ended because it did not stop: it
   * opens again, and the reply goes out once.
   */
  async send(
    text: string,
    images: readonly SentImage[] = [],
    numbering?: MessageNumbering,
  ): Promise<void> {
    // The first try has the number the card kept already; each retry is another message with a
    // number of its own, which the card keeps in its place before it goes.
    let tries = 0;
    const reply = () => {
      tries += 1;
      const messageId =
        numbering === undefined ? undefined : tries === 1 ? numbering.first : newMessageNumber();
      if (messageId !== undefined && tries > 1) numbering?.renumbered(messageId);
      return this.client.request({
        kind: "session.send",
        sessionId: this.sessionId,
        text,
        ...(images.length === 0 ? {} : { images: [...images] }),
        ...(messageId === undefined ? {} : { messageId }),
      });
    };
    try {
      await reply();
    } catch (failure) {
      if (!(failure instanceof RequestFailure) || !NOT_TAKEN.has(failure.code)) throw failure;
      await this.openSession();
      await this.attachAndLoad();
      await reply();
    }
  }

  readImage(imageId: string): Promise<string> {
    return readSessionImage(this.client, this.sessionId, imageId);
  }

  checkMessage(messageId: string): ReturnType<typeof checkSentMessage> {
    return checkSentMessage(this.client, messageId);
  }

  readMessage(messageId: string): Promise<string> {
    return readSentMessage(this.client, messageId);
  }

  async interrupt(): Promise<void> {
    await this.client.request({ kind: "session.interrupt", sessionId: this.sessionId });
  }

  loadEarlier(): Promise<void> {
    return readEarlier(this.read, this.hold);
  }

  retryEarlier(): Promise<void> {
    return readEarlierAgain(this.read, this.hold);
  }

  loadLater(): Promise<void> {
    return readLater(this.read, this.hold);
  }

  readerAtLiveEnd(live: boolean): void {
    this.hold.set((current) => ({ window: applyReaderAtLiveEnd(current.window, live) }));
  }

  showLatest(): Promise<boolean> {
    return readLatest(this.read, this.hold);
  }

  /**
   * Attaches and loads the newest page. One open runs at a time: a reconnect or a resync during an
   * open runs one more after it, so two opens never race to show the conversation or its failure.
   */
  private load(): Promise<void> {
    if (this.opening !== null) {
      this.openAgain = true;
      return this.opening;
    }
    const run = async () => {
      try {
        do {
          this.openAgain = false;
          await this.openOnce();
        } while (this.openAgain && !this.closed);
      } finally {
        this.opening = null;
      }
    };
    this.opening = run();
    return this.opening;
  }

  /**
   * Whether someone already watches what the session says: its live page showed, or the
   * conversation starts here with the message just sent. Until then an item is part of what opens,
   * such as the growing reply an attach repeats, and shows with the page instead of arriving.
   */
  private get watched(): boolean {
    return this.live || this.target.firstMessage !== undefined;
  }

  /** Attaches and loads the newest page, opening the session first when it does not run. */
  private async openOnce(): Promise<void> {
    try {
      if (this.target.reopenNatively === true) await this.openSession("native");
      else if (this.target.running === false) {
        // The index the session left shows while the session opens.
        void this.range("latest").then(
          (page) => this.showStored(page),
          () => undefined,
        );
        await this.openSession();
      }
      await this.attachAndLoad();
    } catch (failure) {
      if (!(failure instanceof RequestFailure) || failure.code !== "session_not_found") {
        this.hold.set({ error: openFailed(failure, openStep(this.shown)) });
        return;
      }
      try {
        performance.mark("lervo:conversation-not-running");
        await this.openSession();
        await this.attachAndLoad();
      } catch (reopening) {
        this.hold.set({ error: openFailed(reopening, openStep(this.shown)) });
      }
    }
  }

  /**
   * Opens the workspace's session, in the native conversation when `mode` says so: the session
   * host answers with the session it runs, or the core resumes the same one.
   */
  private async openSession(mode?: "native"): Promise<void> {
    const opened = await this.client.request({
      kind: "session.open",
      workspaceId: this.target.workspaceId,
      ...(mode === undefined ? {} : { conversationMode: mode }),
    });
    performance.mark("lervo:conversation-opened");
    if (opened.kind !== "session.opened" || opened.sessionId === this.sessionId) return;
    this.sessionId = opened.sessionId;
    this.heard = 0;
  }

  private async attachAndLoad(): Promise<void> {
    await this.client.post({ kind: "session.attach", sessionId: this.sessionId, afterSequence: 0 });
    // `lervo:` marks time each step of opening a conversation for the interface harness.
    performance.mark("lervo:conversation-attached");
    const page = await this.range("latest");
    performance.mark("lervo:conversation-page");
    // A session that does not run answers from the index it left: that shows, and it opens.
    if (page.stored === true) {
      this.showStored(page);
      throw new RequestFailure("session_not_found");
    }
    const state = useConversationStore.getState();
    // Attaching again to the session it already shows (a reconnect, a resync, a send that
    // reopened it) keeps the window, so the reader's place and earlier pages stay.
    const again = this.live && state.sessionId === this.sessionId;
    this.live = true;
    this.shown = "live";
    const current = state.window;
    // Until the session reports the first message, the stand-in stays.
    const waiting = page.items.length === 0 && current.items[0]?.itemId === FIRST_MESSAGE_ID;
    this.hold.set({
      sessionId: this.sessionId,
      window: waiting
        ? current
        : again
          ? applyLatest(current, page)
          : applyPage(emptyWindow, page, "latest"),
      error: null,
    });
  }

  /**
   * Shows a page the session's index answered while the session does not run, until the live
   * page arrives. The stand-in of work just sent stays, as it does for an empty live page.
   */
  private showStored(page: ConversationPageMessage): void {
    const current = useConversationStore.getState().window;
    if (this.live || this.closed || page.stored !== true || page.items.length === 0) return;
    if (current.items[0]?.itemId === FIRST_MESSAGE_ID) return;
    performance.mark("lervo:conversation-stored");
    this.shown = "saved";
    // The index can answer after the open failed: the failure then names the saved rows.
    this.hold.set(({ error }) => ({
      sessionId: this.sessionId,
      window: applyPage(emptyWindow, page, "latest"),
      ...(error === null ? {} : { error: { ...error, step: openStep(this.shown) } }),
    }));
  }

  /** Reads one page of the session the controller shows, for the history reads. */
  private readonly read: ReadPage = (side, anchor) => this.range(side, anchor);

  private async range(side: "latest" | "before" | "after", anchor?: string) {
    const answer = await this.client.request({
      kind: "conversation.range",
      sessionId: this.sessionId,
      // The newest page and each earlier page both read toward the start.
      direction: side === "after" ? "after" : "before",
      limit: PAGE_ITEMS,
      ...(anchor === undefined ? {} : { anchorItemId: anchor }),
    });
    if (answer.kind !== "conversation.page") throw new RequestFailure("range_invalid");
    return answer;
  }

  /**
   * Opens the conversation again when its open failed but its session reports new items: the
   * attach took effect and only a later request failed, such as a newest page that timed out, so
   * live items arrive under the failure. The failure stays only while the conversation is not
   * open; an open that succeeds clears it, and one that fails shows its own failure. Only an item
   * past the newest sequence heard is news. An answer to a request, the status each attach sends,
   * and the open item an attach repeats are not, so neither a late page nor an attach asks a host
   * slower than the request deadline again and again (pli_c3aec78f).
   */
  private reopenOnNews(sequence: number): void {
    const news = sequence > this.heard;
    this.heard = Math.max(this.heard, sequence);
    if (!news || this.opening !== null || this.closed) return;
    if (useConversationStore.getState().error !== null) void this.load();
  }

  private receive(message: HostMessage): void {
    if (!("sessionId" in message) || message.sessionId !== this.sessionId) return;
    // This client fell behind and the session host dropped its queue: attach and load again.
    if (message.kind === "session.resync_required") {
      void this.load();
      return;
    }
    if (message.kind !== "conversation.delta" && message.kind !== "conversation.appended") return;
    this.reopenOnNews(message.sequence);
    if (message.kind === "conversation.delta") {
      this.deltas.add(message.itemId, message.append);
      return;
    }
    this.deltas.release();
    const state = useConversationStore.getState();
    if (!this.watched) {
      this.hold.set({ window: applyAppended(state.window, message.items) });
      return;
    }
    const { window, arrived, added } = appendLive(state.window, state.arrived, message.items);
    this.hold.set({ window, arrived });
    forgetArrivals(added, (done) =>
      this.hold.set((current) => ({
        arrived: withoutArrivals(current.arrived, done),
      })),
    );
  }
}
