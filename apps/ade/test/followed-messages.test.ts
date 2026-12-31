// What the reader opened or chose stays with its message when a session host that starts
// again puts items into its index, which gives every later item ID to another message.
import type {
  ClientMessage,
  ConversationItem,
  ConversationPageMessage,
  HostMessage,
} from "@lervo/session-host-contract";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { heldWordOf, heldWords, shownPlain } from "../src/features/conversation/model/held-words";
import { withMovedPage } from "../src/features/conversation/model/moved-index";
import type { ChoiceQuestion } from "../src/features/conversation/model/question-fates";
import { EMPTY_DRAFT } from "../src/features/conversation/model/questions";
import { roomView } from "../src/features/conversation/model/room";
import { RoomMembers } from "../src/features/conversation/model/room-members";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { rowOf } from "../src/features/conversation/model/row-names";
import { type ConversationWindow, emptyWindow } from "../src/features/conversation/model/window";
import { useQuestionsView } from "../src/features/conversation/view/Conversation/questions-view";
import { useDrafts } from "../src/features/conversation/view/QuestionDock/drafts";
import { ToolLine } from "../src/features/conversation/view/ToolLine/ToolLine";
import { ToolLinesProvider } from "../src/features/conversation/view/ToolLinesProvider/ToolLinesProvider";
import type { SessionHost } from "../src/ports";
import { emptyPage } from "./empty-page";
import { everyMessage } from "./every-message";

type Kind = ConversationItem["kind"];
type Of<K extends Kind> = Extract<ConversationItem, { kind: K }>;
/** An item without its place, since the index names it. */
type Said = { [K in Kind]: Omit<Of<K>, "itemId"> }[Kind];
type ToolItem = Of<"tool_activity">;

const state = "complete" as const;
const user = (createdAtMs: number, text: string): Said => ({
  kind: "user_message",
  createdAtMs,
  state,
  text,
});
const reply = (createdAtMs: number, text: string): Said => ({
  kind: "agent_message",
  createdAtMs,
  state,
  text,
});
const notice = (createdAtMs: number, code: string): Said => ({
  kind: "lervo_notice",
  createdAtMs,
  state,
  code,
  parameters: {},
});
const tool = (createdAtMs: number, path: string): Said => ({
  kind: "tool_activity",
  createdAtMs,
  state,
  tool: {
    name: "Edit",
    status: "succeeded",
    calls: 1,
    detail: {
      subject: { kind: "path", text: path },
      preview: { format: "diff", lines: [`+${path} changed`], omittedLines: 0 },
    },
  },
});
const question = (createdAtMs: number, text: string): Said => ({
  kind: "question",
  createdAtMs,
  state,
  text,
  choices: {
    requestId: `req_${createdAtMs}`,
    questions: [
      {
        question: text,
        header: "",
        multiSelect: false,
        options: [{ label: "Yes", description: "" }],
      },
    ],
  },
});

/** The newest page of a session whose index holds `index`, each item named by its place. */
const pageOf = (index: readonly Said[], sessionId = "ses_1"): ConversationPageMessage => ({
  kind: "conversation.page",
  requestId: "req_1",
  sessionId,
  items: index.map((said, place) => ({ ...said, itemId: `i${place}` }) as ConversationItem),
  hasEarlier: false,
  hasLater: false,
});
const windowOf = (index: readonly Said[]): ConversationWindow => ({
  ...emptyWindow,
  items: pageOf(index).items,
});
/** The window over `before` once its session host started again with `after` as its index. */
const moved = (before: ConversationWindow, after: readonly Said[]): ConversationWindow =>
  withMovedPage(before, emptyWindow, pageOf(after));

/** Runs `hook` over each value it is given in turn, and answers what it returned last. */
async function running<Given, Answer>(hook: (given: Given) => Answer, first: Given) {
  const answers: Answer[] = [];
  const Runs = ({ given }: { given: Given }) => {
    answers.push(hook(given));
    return null;
  };
  const root = createRoot(emptyPage());
  const render = (given: Given) => act(async () => root.render(createElement(Runs, { given })));
  await render(first);
  return {
    render,
    now: () => answers.at(-1)!,
    end: () => act(async () => root.unmount()),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  useRoomStore.setState(useRoomStore.getInitialState());
});

describe("a session host that starts again with items put in before the others", () => {
  it("leaves the tool line the reader opened open, and no other", () => {
    const index = [tool(2, "one.ts"), tool(3, "two.ts")];
    const before = windowOf(index);
    const opened = [rowOf(before.items[0]!)];
    const open = (window: ConversationWindow) =>
      window.items.map((item) =>
        renderToStaticMarkup(
          createElement(
            IntlProvider,
            { locale: "en", messages: everyMessage },
            createElement(
              ToolLinesProvider,
              { conversation: {}, opened },
              createElement(ToolLine, { item: item as ToolItem }),
            ),
          ),
        ).includes('aria-expanded="true"'),
      );
    expect(open(before)).toEqual([true, false]);
    expect(open(moved(before, [tool(1, "missed.ts"), ...index]))).toEqual([false, true, false]);
  });

  it("keeps what the owner chose with its question, and the question the card shows", async () => {
    const first = question(2, "First?");
    // Another agent asks too, and its session's index stays as it is.
    const other = {
      agentId: "agt_b",
      sessionId: "ses_b",
      window: windowOf([question(1, "Other?")]),
    };
    const before = windowOf([first]);
    const view = await running((lead: ConversationWindow) => {
      const questions = useQuestionsView(roomView(lead, "agt_a", [other]), true, () => undefined);
      return { questions, drafts: useDrafts(questions.threads.waiting) };
    }, before);
    const waiting = (text: string): ChoiceQuestion =>
      view.now().questions.threads.waiting.find((each) => each.text === text)!;
    const draft = {
      step: 0,
      picks: new Map([[0, { labels: ["Yes"], other: false, words: "" }]]),
    };
    expect(view.now().questions.shown).toBe("ses_b:i0");
    await act(async () => view.now().questions.show("i0", "tab"));
    await act(async () => view.now().drafts.keep(waiting("First?"), draft));
    await act(async () => view.now().drafts.markSent(waiting("First?")));
    expect(view.now().questions.shown).toBe("i0");

    await view.render(moved(before, [reply(0, "Missed."), reply(1, "Too."), first]));
    expect(waiting("First?").itemId).toBe("i2");
    expect(view.now().questions.shown).toBe("i2");
    expect(view.now().drafts.draftOf(waiting("First?"))).toBe(draft);
    expect(view.now().drafts.isSent(waiting("First?"))).toBe(true);
    expect(view.now().drafts.draftOf(waiting("Other?"))).toBe(EMPTY_DRAFT);
    await view.end();
  });

  it("leaves each message of a joined agent in its row", async () => {
    const said = [reply(2, "one"), reply(3, "two"), reply(4, "three")];
    let index: readonly Said[] = said;
    const listeners = new Set<(message: HostMessage) => void>();
    const tell = (message: HostMessage) => listeners.forEach((listener) => listener(message));
    const client = {
      connection: "connected",
      post: async (built: () => ClientMessage) => built().kind,
      request: async () => pageOf(index, "ses_a"),
      send: async () => undefined,
      onMessage: (listener: typeof tell) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      onState: () => () => undefined,
    } as unknown as SessionHost;
    const members = new RoomMembers(
      client,
      "agt_lead",
      () => true,
      () => false,
      (run) => run(),
    );
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
    /** The row each message stands in as the timeline names it, by its words. */
    const rows = () => {
      const lanes = Object.values(useRoomStore.getState().members);
      const { items } = roomView(emptyWindow, "agt_lead", lanes).window;
      return new Map(items.map((item) => ["text" in item ? item.text : "", rowOf(item)]));
    };
    members.follow([{ agentId: "agt_a", sessionId: "ses_a" }]);
    await settle();
    const before = rows();
    expect([...before.values()]).toEqual(["ses_a:i0", "ses_a:i1", "ses_a:i2"]);
    index = [reply(1, "missed"), ...said, reply(5, "more")];
    tell({ kind: "session.resync_required", sessionId: "ses_a" });
    await settle();
    tell({
      kind: "conversation.appended",
      sessionId: "ses_a",
      sequence: 9,
      items: [{ ...reply(6, "last"), itemId: "i5" } as ConversationItem],
    });
    const after = rows();
    expect([...after.keys()]).toEqual(["missed", "one", "two", "three", "more", "last"]);
    for (const [text, row] of before) expect(after.get(text)).toBe(row);
    // What came between, and what came since, stand in rows no message had.
    expect(new Set(after.values()).size).toBe(after.size);
    members.close();
  });

  it("keeps folded words behind the line the reader opened, and shown words shown", () => {
    const index = [
      reply(2, "answer"),
      notice(3, "answer_held"),
      reply(4, "closing words"),
      notice(5, "turn_ended"),
    ];
    const before = windowOf(index);
    const folds = heldWords(before.items, new Set());
    expect(heldWordOf(folds, "i2")).toEqual({
      line: "i2",
      row: "i2",
      count: 1,
    });
    // Two more items before it all give the answer's words, which showed, another ID each.
    const after = moved(before, [user(1, "missed"), reply(1.5, "too"), ...index]);
    const again = heldWords(after.items, shownPlain(before.items, folds));
    expect(heldWordOf(again, "i4")).toEqual({
      line: "i4",
      row: "i2",
      count: 1,
    });
    // And one the window showed plain, whose mark came with the history before it, stays plain.
    const plain = windowOf([reply(4, "closing words"), notice(5, "turn_ended")]);
    const shown = shownPlain(plain.items, heldWords(plain.items, new Set()));
    expect(heldWords(moved(plain, index).items, shown).lines.size).toBe(0);
  });
});
