import type { ClientMessage, ConversationItem, HostMessage } from "@lervo/session-host-contract";
import { describe, expect, it, vi } from "vitest";

import { ConversationController } from "../src/features/conversation/model/controller";
import { withLivePage } from "../src/features/conversation/model/live-page";
import { laneOf } from "../src/features/conversation/model/questions";
import { RecentWindows } from "../src/features/conversation/model/recent";
import {
  earlierRetryable,
  shownEarlierFailure,
} from "../src/features/conversation/model/earlier-failure";
import { shownLatestFailure } from "../src/features/conversation/model/latest-failure";
import { useConversationStore } from "../src/features/conversation/model/store";
import { settled } from "../src/features/conversation/model/window";
import {
  type HostTransport,
  SessionHostClient,
  type ShellMessage,
} from "../src/platform/session-host";
import { reachedHost } from "./reached-host";

const item = (
  position: number,
  text: string,
  state: "streaming" | "complete" = "complete",
): ConversationItem => ({
  kind: "agent_message",
  itemId: `i${position}`,
  createdAtMs: position,
  state,
  text,
});

/**
 * A session host that runs only `ses_new`, which `session.open` starts. With `stored`, the index
 * `ses_old` left answers its ranges, as a current session host's does. With `heldElsewhere`,
 * another session host runs the session, so `session.open` refuses it.
 */
async function scriptedHost(
  options: {
    stored?: boolean;
    /** Whether the index's pages wait until a test answers them late. */
    lateStored?: boolean;
    /** Whether that index was never synced, so a range that asks for a `synced` one is refused. */
    unsynced?: boolean;
    /** What that index holds. */
    saved?: readonly ConversationItem[];
    /** What `ses_old`'s live page holds once `session.open` started that same session again. */
    resumes?: readonly ConversationItem[];
    heldElsewhere?: boolean;
    /** Why each `session.send` fails, in order; the ones after them succeed. */
    refusals?: ("session_ended" | "session_not_found" | "application_timeout")[];
    /**
     * With it, the newest page has an earlier one, and each read of it fails with these codes in
     * order; the reads after them answer it.
     */
    earlier?: string[];
    /** Why each read of the newest page after the first fails, in order; the ones after answer. */
    latest?: string[];
    /** How many of `ses_new`'s first ranges go unanswered until a test answers them late. */
    silentRanges?: number;
    /** Whether `ses_new`'s reads from an item go unanswered until a test answers them late. */
    holdPages?: boolean;
    /** How many reads of `ses_new`'s newest page after the first go unanswered until answered late. */
    holdLatest?: number;
    /**
     * Whether each attach of `ses_new` sends what a session host's does: the open item again at
     * the newest sequence, then the session's status.
     */
    attachAnswers?: boolean;
    /** Whether `ses_new` starts between its first attach, which is refused, and the next read. */
    startsAfterAttach?: boolean;
  } = {},
) {
  let starts = options.startsAfterAttach === true;
  let silentRanges = options.silentRanges ?? 0;
  let holdLatest = options.holdLatest ?? 0;
  /** How many reads of `ses_new`'s newest page it has had. */
  let newest = 0;
  /** The requests' timeouts, which run only when a test runs them. */
  const timeouts: (() => void)[] = [];
  /** The answers of the ranges that went unanswered, which run only when a test runs them. */
  const late: (() => void)[] = [];
  let emit: (message: ShellMessage) => void = () => undefined;
  const sent: ClientMessage[] = [];
  const answer = (message: HostMessage) => queueMicrotask(() => emit(message));
  const transport: HostTransport = {
    async connect(onControl) {
      emit = onControl;
      onControl(reachedHost);
    },
    async send(message) {
      sent.push(message);
      if (
        message.kind === "session.attach" &&
        message.sessionId === "ses_new" &&
        options.attachAnswers === true
      ) {
        answer({
          kind: "conversation.appended",
          sessionId: "ses_new",
          sequence: 2,
          items: [item(2, "Hel", "streaming")],
        });
        answer({ kind: "session.status", sessionId: "ses_new", sequence: 2, status: "working" });
      }
      const { resumes } = options;
      const resumed =
        resumes !== undefined &&
        options.heldElsewhere !== true &&
        sent.some(({ kind }) => kind === "session.open");
      if (
        message.kind === "session.attach" &&
        !resumed &&
        (message.sessionId !== "ses_new" || starts)
      ) {
        if (message.sessionId === "ses_new") starts = false;
        answer({
          kind: "request.failed",
          requestId: message.requestId,
          code: "session_not_found",
          parameters: {},
        });
      }
      const answerStored =
        options.lateStored === true
          ? (reply: HostMessage) => late.push(() => answer(reply))
          : answer;
      if (message.kind === "conversation.range" && resumed)
        answer({
          kind: "conversation.page",
          requestId: message.requestId,
          sessionId: message.sessionId,
          items: [...resumes],
          hasEarlier: false,
          hasLater: false,
        });
      else if (message.kind === "conversation.range" && message.sessionId !== "ses_new")
        answerStored(
          options.stored === true && !(options.unsynced === true && message.synced === true)
            ? {
                kind: "conversation.page",
                requestId: message.requestId,
                sessionId: message.sessionId,
                items: [...(options.saved ?? [item(1, "Stored")])],
                hasEarlier: false,
                hasLater: false,
                stored: true,
              }
            : {
                kind: "request.failed",
                requestId: message.requestId,
                code: "session_not_found",
                parameters: {},
              },
        );
      if (message.kind === "conversation.range" && message.sessionId === "ses_new") {
        const { requestId } = message;
        if (message.anchorItemId === undefined) newest += 1;
        const refused =
          message.anchorItemId === undefined
            ? newest > 1
              ? options.latest?.shift()
              : undefined
            : options.earlier?.shift();
        const page = () =>
          answer(
            refused !== undefined
              ? { kind: "request.failed", requestId, code: refused, parameters: {} }
              : {
                  kind: "conversation.page",
                  requestId,
                  sessionId: "ses_new",
                  items:
                    message.anchorItemId === undefined
                      ? [item(1, "Earlier"), item(2, "Hel", "streaming")]
                      : message.direction === "after"
                        ? [item(3, "Read after")]
                        : [item(0, "Read before")],
                  hasEarlier: message.anchorItemId === undefined && options.earlier !== undefined,
                  hasLater: message.anchorItemId !== undefined && message.direction === "after",
                },
          );
        if (options.holdPages === true && message.anchorItemId !== undefined) late.push(page);
        else if (message.anchorItemId === undefined && newest > 1 && holdLatest > 0) {
          holdLatest -= 1;
          late.push(page);
        } else if (silentRanges > 0) {
          silentRanges -= 1;
          late.push(page);
        } else page();
      }
      if (message.kind === "session.send") {
        const refused = options.refusals?.shift();
        answer(
          refused === undefined
            ? { kind: "session.sent", requestId: message.requestId, sessionId: message.sessionId }
            : {
                kind: "request.failed",
                requestId: message.requestId,
                code: refused,
                parameters: {},
              },
        );
      }
      if (message.kind === "session.open" && options.heldElsewhere === true)
        answer({
          kind: "request.failed",
          requestId: message.requestId,
          code: "session_start_failed",
          parameters: { reason: "session_held_elsewhere" },
        });
      else if (message.kind === "session.open")
        answer({
          kind: "session.opened",
          requestId: message.requestId,
          sessionId: resumes === undefined ? "ses_new" : "ses_old",
          workspaceId: message.workspaceId,
          conversationMode: "native",
          channel: 1,
        });
    },
  };
  const client = new SessionHostClient(transport, (run) => {
    timeouts.push(run);
    return 0 as unknown as ReturnType<typeof setTimeout>;
  });
  client.start();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return {
    client,
    sent,
    timeouts,
    late,
    emit: (message: HostMessage) => emit(message),
    /** Leaves the next `count` ranges of `ses_new` unanswered, as `silentRanges` does at first. */
    silence: (count: number) => {
      silentRanges += count;
    },
  };
}

describe("the conversation controller", () => {
  it("shows the page a stopped session's index holds while it opens the session", async () => {
    for (const running of [undefined, false]) {
      const host = await scriptedHost({ stored: true });
      const shown: string[][] = [];
      const stop = useConversationStore.subscribe((state) =>
        shown.push(state.window.items.map((entry) => ("text" in entry ? entry.text : ""))),
      );
      const controller = new ConversationController(
        host.client,
        {
          pagesNameSequence: () => false,
          workspaceId: "wsp_1",
          sessionId: "ses_old",
          ...(running === undefined ? {} : { running }),
        },
        () => undefined,
      );
      await controller.open();
      await new Promise((resolve) => setTimeout(resolve, 0));
      stop();
      // The stored page showed first, and the live page replaced it once the session opened.
      expect(shown).toContainEqual(["Stored"]);
      expect(shown.at(-1)).toEqual(["Earlier", "Hel"]);
      expect(useConversationStore.getState()).toMatchObject({ sessionId: "ses_new", error: null });
      expect(host.sent.filter((message) => message.kind === "session.open")).toHaveLength(1);
      controller.close();
    }
  });

  /** Opens `ses_old`, which does not run, on a session host that can hold back unsynced pages. */
  async function openStopped(options: Parameters<typeof scriptedHost>[0]) {
    useConversationStore.setState(useConversationStore.getInitialState());
    const host = await scriptedHost(options);
    const shown: { items: string[]; arrived: string[] }[] = [];
    const stop = useConversationStore.subscribe(({ window, arrived }) =>
      shown.push({ items: window.items.map(({ itemId }) => itemId), arrived: [...arrived] }),
    );
    const target = { workspaceId: "wsp_1", sessionId: "ses_old", running: false };
    const controller = new ConversationController(
      host.client,
      { ...target, pagesNameSequence: () => false, holdsUnsynced: () => true },
      () => undefined,
      new RecentWindows(),
    );
    await controller.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    stop();
    controller.close();
    return { shown, host };
  }

  // The live page took the saved rows' place whole, and its new rows carried those in view up by
  // their height in one frame (pli_064d5f30).
  it("keeps the saved rows as the live page lands and lets only what follows them arrive", async () => {
    const live = [item(1, "Stored"), item(2, "Said since"), item(3, "")];
    const { shown } = await openStopped({ stored: true, resumes: live });
    const first = shown.findIndex(({ items }) => items.length > 0);
    expect(shown[first]).toEqual({ items: ["i1"], arrived: [] });
    // A reply without words has no row yet, so it does not arrive.
    expect(shown.at(-1)).toEqual({ items: ["i1", "i2", "i3"], arrived: ["i2"] });
    expect(shown.slice(first).every(({ items }) => items[0] === "i1")).toBe(true);
  });

  it("shows the live page alone when it does not reach the last saved row", async () => {
    const { shown } = await openStopped({ stored: true, resumes: [item(7, "Much later")] });
    expect(shown.at(-1)).toEqual({ items: ["i7"], arrived: [] });
  });

  // IDs are places in the index, so a message put in between gives every later ID to another one,
  // and the last saved ID still stands in the page (Orin, pli_fae9f1d0).
  describe("a live page with a message the saved rows lacked", () => {
    const placed = (from: number, ...texts: string[]) =>
      texts.map((text, at) => item(from + at, text));
    const saved = placed(0, "a", "b", "c", "d");
    const resumes = placed(1, "b", "missed", "c", "d", "e");
    const texts = () =>
      useConversationStore.getState().window.items.map((row) => ("text" in row ? row.text : ""));
    const stopped = { workspaceId: "wsp_1", sessionId: "ses_old", running: false } as const;
    const controllerOf = (client: SessionHostClient, holds: boolean) =>
      new ConversationController(
        client,
        { ...stopped, pagesNameSequence: () => false, holdsUnsynced: () => holds },
        () => undefined,
        new RecentWindows(),
      );
    const answered = () => new Promise((resolve) => setTimeout(resolve, 0));

    it("takes their place when an older session host showed them", async () => {
      const host = await scriptedHost({ stored: true, unsynced: true, saved, resumes });
      const controller = controllerOf(host.client, false);
      await controller.open();
      await answered();
      expect(texts()).toEqual(["b", "missed", "c", "d", "e"]);
      controller.close();
    });

    it("takes their place when a failed open showed them", async () => {
      const options = { stored: true, unsynced: true, heldElsewhere: true, saved, resumes };
      const host = await scriptedHost(options);
      const controller = controllerOf(host.client, true);
      await controller.open();
      await vi.waitFor(() => expect(texts()).toEqual(["a", "b", "c", "d"]));
      options.heldElsewhere = false;
      // News of the session opens it again.
      host.emit({
        kind: "conversation.appended",
        sessionId: "ses_old",
        sequence: 9,
        items: [item(5, "e")],
      });
      await vi.waitFor(() => expect(useConversationStore.getState().error).toBeNull());
      expect(texts()).toEqual(["b", "missed", "c", "d", "e"]);
      controller.close();
    });

    it("takes their place when they came late and the attach repeated a growing reply", async () => {
      const window = {
        items: [...placed(0, "a", "b"), item(4, "Hel", "streaming")],
        hasEarlier: false,
        hasLater: false,
      };
      const page = {
        kind: "conversation.page" as const,
        requestId: "req_live",
        sessionId: "ses_old",
        items: [...placed(0, "a", "b", "c", "d"), item(4, "Hello", "streaming")],
        hasEarlier: false,
        hasLater: false,
      };
      const landed = withLivePage(window, page, "saved", true).window;
      expect(landed.items).toEqual(page.items);
    });
  });

  it("keeps the saved rows when only the last one grew since", async () => {
    const { shown } = await openStopped({
      stored: true,
      saved: [item(0, "Before"), item(1, "Hel", "streaming")],
      resumes: [item(1, "Hello"), item(2, "Next")],
    });
    expect(shown.at(-1)).toEqual({ items: ["i0", "i1", "i2"], arrived: ["i2"] });
  });

  // An index never brought to its transcript lacked rows between those it held.
  it("shows no page of an index never synced until the live page comes", async () => {
    const live = [item(0, "Missed"), item(1, "Stored")];
    const { shown, host } = await openStopped({ stored: true, unsynced: true, resumes: live });
    const windows = shown.map(({ items }) => items).filter((items) => items.length > 0);
    expect(new Set(windows.map(String))).toEqual(new Set(["i0,i1"]));
    expect(host.sent.filter(({ kind }) => kind === "conversation.range")).toMatchObject([
      { synced: true },
      { synced: true },
    ]);
  });

  it("shows the rows it held back once the session cannot start", async () => {
    const { shown } = await openStopped({ stored: true, unsynced: true, heldElsewhere: true });
    expect(shown.at(-1)?.items).toEqual(["i1"]);
    expect(useConversationStore.getState().error).toMatchObject({ step: "resume" });
  });

  // A live page after a refused attach showed as a conversation that no live item ever reached.
  it("attaches again when the session started after its attach was refused", async () => {
    const host = await scriptedHost({ startsAfterAttach: true });
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
      () => undefined,
    );
    await controller.open();
    const kinds = host.sent.map((message) => message.kind);
    expect(kinds.filter((kind) => kind === "session.attach")).toHaveLength(2);
    expect(kinds.filter((kind) => kind === "session.open")).toHaveLength(1);
    expect(useConversationStore.getState()).toMatchObject({ sessionId: "ses_new", error: null });
    controller.close();
  });

  it("reads an image from the session of the agent whose message carries it", async () => {
    const host = await scriptedHost();
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
      () => undefined,
    );
    await controller.open();
    void controller.readImage("img", laneOf("i1")).catch(() => undefined);
    void controller.readImage("img", laneOf("ses_joined:i1")).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const read = host.sent.flatMap((sent) => (sent.kind === "image.read" ? [sent.sessionId] : []));
    expect(read).toEqual(["ses_new", "ses_joined"]);
    controller.close();
  });

  it("opens a session that ended and sends the reply it did not take once", async () => {
    for (const [refusals, sends, opens] of [
      [["session_ended"], 2, 1],
      [["session_not_found"], 2, 1],
      // Nobody can tell whether another failure's reply went out, so it is never sent again.
      [["application_timeout"], 1, 0],
      // A session that ends again gives the reply back.
      [["session_ended", "session_ended"], 2, 1],
    ] as const) {
      const host = await scriptedHost({ refusals: [...refusals] });
      const controller = new ConversationController(
        host.client,
        { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
        () => undefined,
      );
      await controller.open();
      const sent = controller.send("go on").then(
        () => "sent",
        () => "failed",
      );
      const taken = refusals.length < sends && sends > 1;
      expect(await sent).toBe(taken ? "sent" : "failed");
      const kinds = host.sent.map((message) => message.kind);
      expect(kinds.filter((kind) => kind === "session.send")).toHaveLength(sends);
      expect(kinds.filter((kind) => kind === "session.open")).toHaveLength(opens);
      controller.close();
    }
  });

  it("sends a reply's first try under the kept number, and each retry under a new kept one", async () => {
    const host = await scriptedHost({ refusals: ["session_ended"] });
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
      () => undefined,
    );
    await controller.open();
    const kept: string[] = [];
    await controller.send("go on", [], {
      first: "msg_000000000000000000000001",
      renumbered: (messageId) => kept.push(messageId),
    });
    const sent = host.sent.flatMap((message) =>
      message.kind === "session.send" ? [message.messageId] : [],
    );
    expect(sent[0]).toBe("msg_000000000000000000000001");
    expect(sent[1]).toMatch(/^msg_[a-f0-9]{24}$/u);
    expect(sent[1]).not.toBe(sent[0]);
    expect(kept).toEqual([sent[1]]);
    controller.close();
  });

  // A reconnect, a resync, or a send that reopens the session loaded the newest page again and
  // swapped it in for the whole window, so the earlier pages the reader loaded vanished and the
  // view jumped (pli_8ba71878).
  it("keeps the window it shows when it attaches to the same session again", async () => {
    const host = await scriptedHost();
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
      () => undefined,
    );
    await controller.open();
    const earlier = item(0, "Read before");
    const { window } = useConversationStore.getState();
    useConversationStore.setState({
      window: { ...window, items: [earlier, ...window.items], hasEarlier: true },
    });
    host.emit({ kind: "session.resync_required", sessionId: "ses_new" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const kept = useConversationStore.getState().window;
    expect(kept.items.map((entry) => entry.itemId)).toEqual(["i0", "i1", "i2"]);
    expect(kept.items[0]).toBe(earlier);
    expect(kept.hasEarlier).toBe(true);
    controller.close();
  });

  // A failed earlier read only cleared its wait, so the list's end said nothing and every scroll
  // near the top asked the session host again (pli_f95bf0dc).
  it("keeps an earlier read's failure at the window's start, and reads it again only on retry", async () => {
    const host = await scriptedHost({ earlier: ["request_timeout"] });
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
      () => undefined,
    );
    await controller.open();
    const reads = () =>
      host.sent.filter((sent) => sent.kind === "conversation.range" && sent.anchorItemId === "i1")
        .length;
    await controller.loadEarlier();
    expect(useConversationStore.getState()).toMatchObject({
      loadingEarlier: false,
      earlierFailure: { before: "i1", code: "request_timeout" },
    });
    await controller.loadEarlier();
    expect(reads()).toBe(1);
    await controller.retryEarlier();
    expect(reads()).toBe(2);
    const state = useConversationStore.getState();
    expect(state.earlierFailure).toBeNull();
    expect(state.window.items.map((entry) => entry.itemId)).toEqual(["i0", "i1", "i2"]);
    controller.close();
  });

  it("offers no retry for an earlier read the session host refused", async () => {
    const host = await scriptedHost({ earlier: ["range_invalid"] });
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
      () => undefined,
    );
    await controller.open();
    await controller.loadEarlier();
    const failure = useConversationStore.getState().earlierFailure;
    expect(failure).toEqual({ before: "i1", code: "range_invalid" });
    expect(earlierRetryable("range_invalid")).toBe(false);
    expect(earlierRetryable("request_timeout")).toBe(true);
    const sent = host.sent.length;
    await controller.retryEarlier();
    expect(host.sent.length).toBe(sent);
    expect(useConversationStore.getState().earlierFailure).toEqual(failure);
    // The failure belongs to that read: a window that starts at another item shows none.
    const { window } = useConversationStore.getState();
    expect(shownEarlierFailure(failure, window)).toEqual(failure);
    expect(shownEarlierFailure(failure, { ...window, items: window.items.slice(1) })).toBeNull();
    controller.close();
  });

  // A jump whose newest page failed only reported nothing, so the jump stayed and later wrote the
  // end under the reader's hand (Bora on pli_3ad6d6d7).
  it("resolves whether the newest page showed, and keeps a failed read's code with the window's end", async () => {
    const host = await scriptedHost({ latest: ["request_timeout"] });
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
      () => undefined,
    );
    await controller.open();
    const opened = useConversationStore.getState().window;
    const before = { ...opened, items: opened.items.slice(0, 1), hasLater: true };
    useConversationStore.setState({ window: before });
    expect(await controller.showLatest()).toBe(false);
    const failure = useConversationStore.getState().latestFailure;
    expect(failure).toEqual({ after: "i1", code: "request_timeout" });
    expect(useConversationStore.getState().window).toBe(before);
    // The failure belongs to that read: a window that ends at another item or at the live end
    // shows none.
    expect(shownLatestFailure(failure, before)).toEqual(failure);
    expect(shownLatestFailure(failure, { ...before, hasLater: false })).toBeNull();
    expect(shownLatestFailure(failure, opened)).toBeNull();
    // The next jump clears it and shows the newest page.
    expect(await controller.showLatest()).toBe(true);
    const state = useConversationStore.getState();
    expect(state.latestFailure).toBeNull();
    expect(state.window.items.map((entry) => entry.itemId)).toEqual(["i1", "i2"]);
    expect(state.window.hasLater).toBe(false);
    controller.close();
  });

  // A page read from the window's edge before a jump answered after the jump's newest page, and
  // joined it as if read from its edge: older items after the newest ones, and more said to come
  // (Bora on pli_3348749e).
  it.each(["later", "earlier"] as const)(
    "drops the %s page a jump to the latest overtook",
    async (side) => {
      const host = await scriptedHost({ holdPages: true });
      const controller = new ConversationController(
        host.client,
        { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
        () => undefined,
      );
      await controller.open();
      // The reader is far back in the history, away from both ends.
      useConversationStore.setState({
        window: { items: [item(7, "Far back")], hasEarlier: true, hasLater: true },
      });
      const read = side === "later" ? controller.loadLater() : controller.loadEarlier();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(host.late).toHaveLength(1);
      expect(await controller.showLatest()).toBe(true);
      const newest = useConversationStore.getState().window;
      for (const answer of host.late.splice(0)) answer();
      await read;
      const state = useConversationStore.getState();
      expect(state.window).toBe(newest);
      expect(state.window.items.map((entry) => entry.itemId)).toEqual(["i1", "i2"]);
      expect(state.window.hasLater).toBe(false);
      expect(side === "later" ? state.loadingLater : state.loadingEarlier).toBe(false);
      controller.close();
    },
  );

  // Every conversation shares one store, and a read a closed conversation started answered after
  // another opened: it wrote its page, its loading flag, or its failure into the open one, whose
  // item ids match its own, as they are positions in a session (Bora on pli_3348749e).
  it.each([
    { read: "earlier", options: { holdPages: true } },
    { read: "earlier", options: { holdPages: true, earlier: ["request_timeout"] } },
    { read: "later", options: { holdPages: true } },
    { read: "latest", options: { holdLatest: 1 } },
    { read: "latest", options: { holdLatest: 1, latest: ["request_timeout"] } },
  ] as const)(
    "keeps a late $read read of a closed conversation out of the open one",
    async ({ read, options }) => {
      const host = await scriptedHost(options);
      const reader = (workspaceId: string) =>
        new ConversationController(
          host.client,
          { pagesNameSequence: () => false, workspaceId, sessionId: "ses_new" },
          () => undefined,
        );
      const farBack = (text: string) => ({
        window: { items: [item(7, text)], hasEarlier: true, hasLater: true },
      });
      const readSide = (controller: ConversationController) =>
        read === "earlier"
          ? controller.loadEarlier()
          : read === "later"
            ? controller.loadLater()
            : controller.showLatest();
      const closed = reader("wsp_1");
      await closed.open();
      useConversationStore.setState(farBack("Closed conversation"));
      const late = readSide(closed);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(host.late).toHaveLength(1);
      closed.close();
      const opened = reader("wsp_2");
      await opened.open();
      // The open conversation is far back in its own history, at the item the closed one read
      // from, and reads the same side itself.
      useConversationStore.setState(farBack("Open conversation"));
      if (read !== "latest") void readSide(opened);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const before = useConversationStore.getState();
      host.late.shift()?.();
      const shown = await late;
      const after = useConversationStore.getState();
      expect(after.window).toBe(before.window);
      expect(after).toEqual(before);
      if (read === "latest") expect(shown).toBe(false);
      opened.close();
    },
  );

  it("resolves a jump from the live end at once and reads nothing", async () => {
    const host = await scriptedHost({ latest: ["request_timeout"] });
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
      () => undefined,
    );
    await controller.open();
    const sent = host.sent.length;
    expect(await controller.showLatest()).toBe(true);
    expect(host.sent.length).toBe(sent);
    expect(useConversationStore.getState().latestFailure).toBeNull();
    controller.close();
  });

  // The attach took effect and only the newest page timed out, so live items arrived under "The
  // conversation could not open (request_timeout)", which stayed until a reconnect (pli_c3aec78f).
  it("opens again when the session answers after its newest page timed out", async () => {
    const host = await scriptedHost({ silentRanges: 1 });
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
      () => undefined,
      new RecentWindows(),
    );
    const opening = controller.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (const timeout of host.timeouts.splice(0)) timeout();
    await opening;
    expect(useConversationStore.getState()).toMatchObject({
      sessionId: null,
      error: { code: "request_timeout", process: null, step: "open" },
    });

    host.emit({
      kind: "conversation.delta",
      sessionId: "ses_new",
      sequence: 3,
      itemId: "i2",
      append: "l",
    });
    host.emit({
      kind: "conversation.delta",
      sessionId: "ses_new",
      sequence: 4,
      itemId: "i2",
      append: "o",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useConversationStore.getState()).toMatchObject({ sessionId: "ses_new", error: null });
    expect(useConversationStore.getState().window.items.map((entry) => entry.itemId)).toEqual([
      "i1",
      "i2",
    ]);
    // Both items came while one open was under way, so the session was attached again once.
    expect(host.sent.filter((message) => message.kind === "session.attach")).toHaveLength(2);
    controller.close();
  });

  // A resync under an open failure opened again, and the status its attach sends opened a second
  // time beside it: two attaches and two ranges at once, and the later failure covered the open.
  it("runs one open when a resync comes under an open failure, though its attach answers", async () => {
    const host = await scriptedHost({ silentRanges: 1, attachAnswers: true });
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
      () => undefined,
    );
    const opening = controller.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (const timeout of host.timeouts.splice(0)) timeout();
    await opening;
    expect(useConversationStore.getState().error?.code).toBe("request_timeout");

    host.emit({ kind: "session.resync_required", sessionId: "ses_new" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useConversationStore.getState()).toMatchObject({ sessionId: "ses_new", error: null });
    expect(host.sent.filter((message) => message.kind === "session.attach")).toHaveLength(2);
    expect(host.sent.filter((message) => message.kind === "conversation.range")).toHaveLength(2);
    controller.close();
  });

  it("runs a resync that comes during an open after that open, not beside it", async () => {
    const host = await scriptedHost({ silentRanges: 1 });
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
      () => undefined,
    );
    const opening = controller.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    host.emit({ kind: "session.resync_required", sessionId: "ses_new" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(host.sent.filter((message) => message.kind === "session.attach")).toHaveLength(1);

    for (const timeout of host.timeouts.splice(0)) timeout();
    await opening;
    expect(useConversationStore.getState()).toMatchObject({ sessionId: "ses_new", error: null });
    expect(host.sent.filter((message) => message.kind === "session.attach")).toHaveLength(2);
    controller.close();
  });

  // A reopen's newest page timed out too, and its late answer, which names the session, opened the
  // conversation again: a host slower than the deadline was asked again after every deadline.
  it("opens again only on new items, not on a late page or the item an attach repeats", async () => {
    const host = await scriptedHost({ silentRanges: 2, attachAnswers: true });
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
      () => undefined,
    );
    const attaches = () => host.sent.filter((message) => message.kind === "session.attach");
    const opening = controller.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (const timeout of host.timeouts.splice(0)) timeout();
    await opening;

    host.emit({
      kind: "conversation.delta",
      sessionId: "ses_new",
      sequence: 3,
      itemId: "i2",
      append: "l",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(attaches()).toHaveLength(2);
    for (const timeout of host.timeouts.splice(0)) timeout();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useConversationStore.getState().error?.code).toBe("request_timeout");

    for (const page of host.late.splice(0)) page();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(attaches()).toHaveLength(2);
    expect(useConversationStore.getState().error?.code).toBe("request_timeout");

    host.emit({
      kind: "conversation.delta",
      sessionId: "ses_new",
      sequence: 4,
      itemId: "i2",
      append: "o",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useConversationStore.getState()).toMatchObject({ sessionId: "ses_new", error: null });
    expect(attaches()).toHaveLength(3);
    controller.close();
  });

  // A reopen that failed over rows already shown said "could not open", though the conversation
  // showed, and did not say its newer messages might be missing (pli_1e55e429).
  it("names a reconnect that failed over a conversation already shown", async () => {
    const host = await scriptedHost();
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
      () => undefined,
      new RecentWindows(),
    );
    await controller.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const shown = () => useConversationStore.getState().window.items.map((entry) => entry.itemId);
    expect(shown()).toEqual(["i1", "i2"]);
    host.timeouts.splice(0);

    host.silence(1);
    host.emit({ kind: "session.resync_required", sessionId: "ses_new" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (const timeout of host.timeouts.splice(0)) timeout();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useConversationStore.getState().error).toEqual({
      code: "request_timeout",
      process: null,
      step: "reconnect",
    });
    expect(shown()).toEqual(["i1", "i2"]);
    controller.close();
  });

  it("names a session another session host runs, and opens nothing beside it", async () => {
    const host = await scriptedHost({ heldElsewhere: true });
    const controller = new ConversationController(
      host.client,
      {
        pagesNameSequence: () => false,
        workspaceId: "wsp_1",
        sessionId: "ses_old",
        running: false,
      },
      () => undefined,
      new RecentWindows(),
    );
    await controller.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useConversationStore.getState().error).toEqual({
      code: "session_held_elsewhere",
      process: null,
      step: "open",
    });
    expect(host.sent.filter((message) => message.kind === "session.open")).toHaveLength(1);
    expect(host.sent.some((message) => message.kind === "session.attach")).toBe(false);
    controller.close();
  });

  it("names a reconnect that failed over the rows the conversation showed when it was last open", async () => {
    const host = await scriptedHost({ heldElsewhere: true });
    const recent = new RecentWindows();
    recent.remember("ses_old", { items: [item(1, "Seen")], hasEarlier: false, hasLater: false });
    const controller = new ConversationController(
      host.client,
      {
        pagesNameSequence: () => false,
        workspaceId: "wsp_1",
        sessionId: "ses_old",
        running: false,
      },
      () => undefined,
      recent,
    );
    await controller.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useConversationStore.getState().error).toEqual({
      code: "session_held_elsewhere",
      process: null,
      step: "reconnect",
    });
    // The rows are the stopped session's, so the view keys what it keeps by item on that session.
    expect(useConversationStore.getState().sessionId).toBe("ses_old");
    controller.close();
  });

  // The rows of the last visit showed until the newest page replaced them, which moved what was
  // read by up to 3,092 px in the owner's log (pli_36f9d5bb).
  it("shows its newest page first, never the rows of the last visit before it", async () => {
    const host = await scriptedHost();
    const recent = new RecentWindows();
    recent.remember("ses_new", { items: [item(0, "Seen")], hasEarlier: false, hasLater: false });
    const shown: string[][] = [];
    const stop = useConversationStore.subscribe(({ sessionId, window }) => {
      if (sessionId === "ses_new") shown.push(window.items.map((entry) => entry.itemId));
    });
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_new" },
      () => undefined,
      recent,
    );
    await controller.open();
    expect(shown[0]).toEqual(["i1", "i2"]);
    stop();
    controller.close();
  });

  // A session that did not run showed the rows its index saved, and failing to start it read
  // "could not open this conversation" over them (pli_1e55e429).
  it("names a resume that failed over the rows a stopped session saved", async () => {
    const host = await scriptedHost({ stored: true, heldElsewhere: true });
    const controller = new ConversationController(
      host.client,
      {
        pagesNameSequence: () => false,
        workspaceId: "wsp_1",
        sessionId: "ses_old",
        running: false,
      },
      () => undefined,
      new RecentWindows(),
    );
    await controller.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useConversationStore.getState().error).toEqual({
      code: "session_held_elsewhere",
      process: null,
      step: "resume",
    });
    const shown = useConversationStore.getState().window.items.map((entry) => entry.itemId);
    expect(shown).toHaveLength(1);
    expect(useConversationStore.getState().sessionId).toBe("ses_old");
    controller.close();
  });

  // The open failed before the index answered, and the saved rows that arrived later kept the
  // failure's "could not open" over them (pli_df3096ea).
  it("names a resume once the index answers with saved rows after the open failed", async () => {
    const host = await scriptedHost({ stored: true, lateStored: true, heldElsewhere: true });
    const controller = new ConversationController(
      host.client,
      {
        pagesNameSequence: () => false,
        workspaceId: "wsp_1",
        sessionId: "ses_old",
        running: false,
      },
      () => undefined,
      new RecentWindows(),
    );
    await controller.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useConversationStore.getState().error?.step).toBe("open");

    for (const page of host.late.splice(0)) page();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useConversationStore.getState().window.items).toHaveLength(1);
    expect(useConversationStore.getState().error).toEqual({
      code: "session_held_elsewhere",
      process: null,
      step: "resume",
    });
    controller.close();
  });

  it("names a resume when the attach found the session gone and its saved rows showed", async () => {
    const host = await scriptedHost({ stored: true, heldElsewhere: true });
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_old" },
      () => undefined,
      new RecentWindows(),
    );
    await controller.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useConversationStore.getState().error).toEqual({
      code: "session_held_elsewhere",
      process: null,
      step: "resume",
    });
    controller.close();
  });

  it("opens a session the host reported not running at once, asking its index for a page meanwhile", async () => {
    const host = await scriptedHost();
    const controller = new ConversationController(
      host.client,
      {
        pagesNameSequence: () => false,
        workspaceId: "wsp_1",
        sessionId: "ses_old",
        running: false,
      },
      () => undefined,
    );
    await controller.open();
    // No refused attach: the index's page and the open go out together, then the live page.
    expect(host.sent.map((message) => message.kind)).toEqual([
      "conversation.range",
      "session.open",
      "session.attach",
      "conversation.range",
    ]);
    expect(useConversationStore.getState()).toMatchObject({ sessionId: "ses_new", error: null });
    controller.close();
  });

  it("opens a session that no longer runs, loads its newest page, and applies live changes", async () => {
    const host = await scriptedHost();
    const frames: (() => void)[] = [];
    const controller = new ConversationController(
      host.client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_old" },
      (run) => frames.push(run),
    );
    await controller.open();
    expect(host.sent.map((message) => message.kind)).toEqual([
      "session.attach",
      "conversation.range",
      "session.open",
      "session.attach",
      "conversation.range",
    ]);
    expect(useConversationStore.getState().sessionId).toBe("ses_new");

    host.emit({
      kind: "conversation.delta",
      sessionId: "ses_new",
      sequence: 3,
      itemId: "i2",
      append: "lo",
    });
    host.emit({
      kind: "conversation.delta",
      sessionId: "ses_old",
      sequence: 4,
      itemId: "i2",
      append: "x",
    });
    expect(frames).toHaveLength(1);
    frames[0]?.();
    expect(settled(useConversationStore.getState().window).items[1]).toMatchObject({
      text: "Hello",
    });

    host.emit({
      kind: "conversation.appended",
      sessionId: "ses_new",
      sequence: 5,
      items: [item(2, "Hello"), item(3, "Done.")],
    });
    const state = useConversationStore.getState();
    expect(state.window.items.map((entry) => entry.itemId)).toEqual(["i1", "i2", "i3"]);
    expect([...state.arrived]).toEqual(["i3"]);

    controller.close();
    // Sends reach the shell in order, one after another.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(host.sent.at(-1)).toEqual({ kind: "session.detach", sessionId: "ses_new" });
  });

  // The attach repeats the reply that was still growing before the newest page loads. It counted as
  // a live arrival, so its row rose inside the view that was fading in (pli_7a1de43e).
  it("shows a reply that grew before the conversation opened without its entrance", async () => {
    for (const recent of [false, true]) {
      const host = await scriptedHost({ attachAnswers: true });
      const windows = new RecentWindows();
      if (recent)
        windows.remember("ses_new", {
          ...useConversationStore.getInitialState().window,
          items: [item(1, "Earlier")],
        });
      const arrived: string[] = [];
      const stop = useConversationStore.subscribe((state) => arrived.push(...state.arrived));
      const controller = new ConversationController(
        host.client,
        { workspaceId: "wsp_1", sessionId: "ses_new", pagesNameSequence: () => true },
        () => undefined,
        windows,
      );
      await controller.open();
      expect(useConversationStore.getState().window.items.map((entry) => entry.itemId)).toEqual([
        "i1",
        "i2",
      ]);
      expect(arrived).not.toContain("i2");
      // What the session says once the conversation shows still arrives.
      host.emit({
        kind: "conversation.appended",
        sessionId: "ses_new",
        sequence: 3,
        items: [item(3, "Done.")],
      });
      expect([...useConversationStore.getState().arrived]).toEqual(["i3"]);
      stop();
      controller.close();
    }
  });

  it("lets the reply to a first message arrive, which its sender watches from the start", async () => {
    const host = await scriptedHost({ attachAnswers: true });
    const controller = new ConversationController(
      host.client,
      { workspaceId: "wsp_1", sessionId: "ses_new", firstMessage: "Earlier" },
      () => undefined,
    );
    await controller.open();
    expect([...useConversationStore.getState().arrived]).toEqual(["i2"]);
    controller.close();
  });
});
