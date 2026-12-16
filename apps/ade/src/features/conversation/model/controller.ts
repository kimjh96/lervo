import type {
  ConversationPageMessage,
  HostMessage,
  ImageMark,
  SentImage,
} from "@lervo/session-host-contract";

import { failureCode, RequestFailure, type SessionHost } from "../../../ports";
import { forgetArrivals, withoutArrivals } from "../../workspaces/model";
import { type MessageNumbering, newMessageNumber } from "./reply-sending";
import { DeltaBuffer } from "./deltas";
import { earlierRetryable, shownEarlierFailure } from "./earlier-failure";
import { appendLive } from "./live-append";
import { checkSentMessage, readSentMessage, readSessionImage } from "./message-reads";
import { openFailureCode, openFailureProcess } from "./open-failure";
import { RecentWindows } from "./recent";
import type { ConversationSource } from "./source";
import { FIRST_MESSAGE_ID, standInWindow } from "./stand-in";
import { useConversationStore } from "./store";
import { applyDelta, applyLatest, applyPage, emptyWindow, PAGE_ITEMS } from "./window";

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
  private closed = false;
  /** The open under way, which another reason to open joins instead of running beside it. */
  private opening: Promise<void> | null = null;
  /** Whether a reason to open came while an open ran, so one more runs after it. */
  private openAgain = false;
  /** The newest sequence this session's items reached; an item an attach repeats is not news. */
  private heard = 0;

  constructor(
    private readonly client: SessionHost,
    private readonly target: SessionTarget,
    nextFrame: (run: () => void) => void = (run) => requestAnimationFrame(run),
    private readonly recent: RecentWindows = recentWindows,
  ) {
    this.sessionId = target.sessionId;
    this.deltas = new DeltaBuffer((deltas, arrived) => {
      let window = useConversationStore.getState().window;
      for (const [itemId, text] of deltas) window = applyDelta(window, itemId, text);
      useConversationStore.setState({ window, grownAt: Object.fromEntries(arrived) });
    }, nextFrame);
  }

  /**
   * Shows the conversation and attaches to its session. A conversation seen recently shows its
   * last window at once, and the newest page replaces it when it arrives.
   */
  async open(): Promise<void> {
    performance.mark("lervo:conversation-open");
    const first = this.target.firstMessage;
    useConversationStore.setState({
      sessionId: null,
      window:
        first === undefined
          ? (this.recent.get(this.target.sessionId) ?? emptyWindow)
          : standInWindow(first, Date.now(), this.target.firstImages),
      loadingEarlier: false,
      earlierFailure: null,
      loadingLater: false,
      latestFailure: null,
      arrived: new Set(),
      grownAt: {},
      error: null,
      errorProcess: null,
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
    if (state.sessionId === this.sessionId)
      this.recent.remember(this.target.sessionId, state.window);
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

  /**
   * Loads the page before the window's first item. A read that failed is not sent again by
   * scrolling, only by `retryEarlier`, so a session host that does not answer is not asked again
   * at every scroll; the failure keeps its code until then.
   */
  async loadEarlier(): Promise<void> {
    const state = useConversationStore.getState();
    const first = state.window.items[0];
    if (!state.window.hasEarlier || state.loadingEarlier || first === undefined) return;
    if (shownEarlierFailure(state.earlierFailure, state.window) !== null) return;
    useConversationStore.setState({ loadingEarlier: true, earlierFailure: null });
    try {
      const page = await this.range("before", first.itemId);
      useConversationStore.setState({
        window: applyPage(useConversationStore.getState().window, page, "before"),
      });
    } catch (failure) {
      useConversationStore.setState({
        earlierFailure: { before: first.itemId, code: failureCode(failure) },
      });
    } finally {
      useConversationStore.setState({ loadingEarlier: false });
    }
  }

  /** Reads the earlier page that failed again, when its failure says it can succeed. */
  async retryEarlier(): Promise<void> {
    const failure = useConversationStore.getState().earlierFailure;
    if (failure === null || !earlierRetryable(failure.code)) return;
    useConversationStore.setState({ earlierFailure: null });
    await this.loadEarlier();
  }

  /** Loads the page after the window's last item, when the window does not reach the live end. */
  async loadLater(): Promise<void> {
    const state = useConversationStore.getState();
    const last = state.window.items.at(-1);
    if (!state.window.hasLater || state.loadingLater || last === undefined) return;
    useConversationStore.setState({ loadingLater: true });
    try {
      const page = await this.range("after", last.itemId);
      useConversationStore.setState({
        window: applyPage(useConversationStore.getState().window, page, "after"),
      });
    } finally {
      useConversationStore.setState({ loadingLater: false });
    }
  }

  /**
   * Replaces the window with the newest page, for "Jump to latest" after reading history. Resolves
   * whether the window reaches the live end; a page it could not read keeps its code with the item
   * the window ended at as `latestFailure`, which the jump shows, until the next jump.
   */
  async showLatest(): Promise<boolean> {
    const { window } = useConversationStore.getState();
    const last = window.items.at(-1);
    if (!window.hasLater || last === undefined) return true;
    useConversationStore.setState({ latestFailure: null });
    try {
      const page = await this.range("latest");
      useConversationStore.setState({ window: applyPage(emptyWindow, page, "latest") });
      return true;
    } catch (failure) {
      useConversationStore.setState({
        latestFailure: { after: last.itemId, code: failureCode(failure) },
      });
      return false;
    }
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
        useConversationStore.setState({
          error: openFailureCode(failure),
          errorProcess: openFailureProcess(failure),
        });
        return;
      }
      try {
        performance.mark("lervo:conversation-not-running");
        await this.openSession();
        await this.attachAndLoad();
      } catch (reopening) {
        useConversationStore.setState({
          error: openFailureCode(reopening),
          errorProcess: openFailureProcess(reopening),
        });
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
    const current = state.window;
    // Until the session reports the first message, the stand-in stays.
    const waiting = page.items.length === 0 && current.items[0]?.itemId === FIRST_MESSAGE_ID;
    useConversationStore.setState({
      sessionId: this.sessionId,
      window: waiting
        ? current
        : again
          ? applyLatest(current, page)
          : applyPage(emptyWindow, page, "latest"),
      error: null,
      errorProcess: null,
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
    useConversationStore.setState({ window: applyPage(emptyWindow, page, "latest") });
  }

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
    const { window, arrived, added } = appendLive(state.window, state.arrived, message.items);
    useConversationStore.setState({ window, arrived });
    forgetArrivals(added, (done) =>
      useConversationStore.setState((current) => ({
        arrived: withoutArrivals(current.arrived, done),
      })),
    );
  }
}
