// An agent at work reports several times a second, and the shown conversation drew whole for each
// report of any agent of any conversation, in the frames of a scroll too (pli_79964018).
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, expect, it, vi } from "vitest";

import { useRoomStore } from "../src/features/conversation/model/room-store";
import type { ConversationPane } from "../src/features/conversation/view/ConversationPane/ConversationPane";
import { WorkspaceConversation } from "../src/features/conversation/view/WorkspaceConversation/WorkspaceConversation";
import { useWorkspaceStore } from "../src/features/workspaces";
import { type Adapters, AdaptersProvider, type SessionHost } from "../src/ports";
import { emptyPage } from "./empty-page";
import { everyMessage } from "./every-message";

type Pane = Parameters<typeof ConversationPane>[0];

// The pane draws the conversation, which an empty page cannot; each call of it is one drawing.
const pane = vi.hoisted(() => ({ drawn: [] as unknown[] }));
vi.mock("../src/features/conversation/view/ConversationPane/ConversationPane", () => ({
  ConversationPane: (props: unknown) => {
    pane.drawn.push(props);
    return null;
  },
}));

const LEAD = "ses_lead";
const JOINED = "ses_joined";
const ELSEWHERE = "ses_elsewhere";

let root: Root | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  pane.drawn = [];
  vi.unstubAllGlobals();
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
  useRoomStore.setState(useRoomStore.getInitialState());
});

/** Opens a conversation that one agent joined, both at rest. */
async function open(): Promise<void> {
  const host = {
    connection: "connected",
    post: async () => undefined,
    request: async () => ({ items: [], hasEarlier: false, hasLater: false }),
    send: async () => undefined,
    onMessage: () => () => undefined,
    onState: () => () => undefined,
  } as unknown as SessionHost;
  const adapters = {
    host,
    commands: { run: async () => ({ workspaces: [], repositories: [], commands: [] }) },
    replacement: { identity: null, onIdentity: () => () => undefined },
  } as unknown as Adapters;
  useWorkspaceStore.setState({
    workspaces: [
      {
        workspaceId: "wsp_1",
        agentId: "agt_lead",
        sessions: [{ agentId: "agt_joined", sessionId: JOINED }],
      },
    ] as never,
  });
  root = createRoot(emptyPage());
  await act(async () =>
    root?.render(
      createElement(AdaptersProvider, {
        value: adapters,
        children: createElement(
          IntlProvider,
          { locale: "en", messages: everyMessage },
          createElement(WorkspaceConversation, { workspaceId: "wsp_1", sessionId: LEAD }),
        ),
      }),
    ),
  );
}

/** One agent's report, and how often the conversation drew for it. */
async function report(sessionId: string, state: "working" | "thinking"): Promise<number> {
  const before = pane.drawn.length;
  await act(async () =>
    useWorkspaceStore.setState((store) => ({
      statuses: { ...store.statuses, [sessionId]: "working" },
      activities: { ...store.activities, [sessionId]: { state } },
      backgrounds: { ...store.backgrounds, [sessionId]: { tasks: [] } },
    })),
  );
  return pane.drawn.length - before;
}

const onLine = () => (pane.drawn.at(-1) as Pane).line?.map(({ agentId }) => agentId);

it("draws nothing of the conversation for an agent at work in another", async () => {
  await open();
  expect(await report(ELSEWHERE, "working")).toBe(0);
  expect(await report(ELSEWHERE, "thinking")).toBe(0);
  expect(onLine()).toEqual([]);
});

it("draws the conversation for its own agents, the lead and the one that joined", async () => {
  await open();
  expect(await report(JOINED, "working")).toBeGreaterThan(0);
  expect(onLine()).toEqual(["agt_joined"]);
  expect(await report(LEAD, "working")).toBeGreaterThan(0);
  expect(onLine()).toEqual(["agt_lead", "agt_joined"]);
});
