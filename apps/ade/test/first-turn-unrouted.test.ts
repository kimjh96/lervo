import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { HandingOver } from "../src/features/conversation/model/reply-sending";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import type { ConversationPane } from "../src/features/conversation/view/ConversationPane/ConversationPane";
import { WorkspaceConversation } from "../src/features/conversation/view/WorkspaceConversation/WorkspaceConversation";
import { startWork } from "../src/features/start/model/start";
import { useStartStore } from "../src/features/start/model/store";
import { useWorkspaceStore } from "../src/features/workspaces";
import { type Adapters, AdaptersProvider, RequestFailure, type SessionHost } from "../src/ports";
import { emptyPage } from "./empty-page";
import { everyMessage } from "./every-message";
import { storedDrafts } from "./stored-drafts";

type Pane = Parameters<typeof ConversationPane>[0];

// The pane draws the conversation, which an empty page cannot; its `unrouted` is what the card says.
const pane = vi.hoisted(() => ({ props: null as unknown }));
vi.mock("../src/features/conversation/view/ConversationPane/ConversationPane", () => ({
  ConversationPane: (props: unknown) => {
    pane.props = props;
    return null;
  },
}));

const NOBODY_HAS_IT: HandingOver = { has: [], to: () => undefined, took: () => undefined };
const host = {
  connection: "connected",
  post: async () => undefined,
  request: async () => ({ items: [], hasEarlier: false, hasLater: false }),
  send: async () => undefined,
  onMessage: () => () => undefined,
  onState: () => () => undefined,
} as unknown as SessionHost;

/** The conversations the core lists; the first knows its lead only once `leadIsKnown`. */
let leadIsKnown = true;
const listed = () => [
  { workspaceId: "wsp_1", agentId: leadIsKnown ? "agt_lead" : null, sessions: [] },
  { workspaceId: "wsp_2", agentId: "agt_lead", sessions: [] },
];

/** A core that starts work as `wsp_1` and cannot route a turn that may mention an agent. */
const commands = {
  run: async (command: string) => {
    if (command === "workspace.start") return { workspaceId: "wsp_1" };
    if (command === "room.route") throw new RequestFailure("command_unsupported");
    return { workspaces: listed(), repositories: [], commands: ["room.route"] };
  },
};

let root: Root | null = null;

beforeEach(() => {
  leadIsKnown = true;
  useWorkspaceStore.setState({ advertisedCommands: ["room.route"], workspaces: listed() as never });
});

afterEach(async () => {
  await close();
  vi.unstubAllGlobals();
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
  useRoomStore.setState(useRoomStore.getInitialState());
  useStartStore.setState(useStartStore.getInitialState());
});

const start = () =>
  startWork(
    { commands: commands as never, drafts: storedDrafts() },
    {
      ...useStartStore.getInitialState().draft,
      repository: "/repo",
      instruction: "@Arin split this",
      participants: ["agt_lead", "agt_arin"],
    },
    "web",
  );

async function open(workspaceId: string): Promise<void> {
  const adapters = {
    host,
    commands,
    replacement: { identity: null, onIdentity: () => () => undefined },
  } as unknown as Adapters;
  const view = createElement(WorkspaceConversation, {
    workspaceId,
    sessionId: `ses_${workspaceId}`,
  });
  root = createRoot(emptyPage());
  await act(async () =>
    root?.render(
      createElement(AdaptersProvider, {
        value: adapters,
        children: createElement(IntlProvider, { locale: "en", messages: everyMessage }, view),
      }),
    ),
  );
}

async function close(): Promise<void> {
  await act(async () => root?.unmount());
  root = null;
}

const said = () => (pane.props as Pane).unrouted;
const reply = (text: string) =>
  act(async () => void (await (pane.props as Pane).onSend?.(text, [], undefined, NOBODY_HAS_IT)));

it("says that the first instruction went unrouted once its conversation opens", async () => {
  await start();
  await open("wsp_1");
  expect(said()).toBe("command_unsupported");
});

it("still says so once the list names the lead, and when it opens again", async () => {
  leadIsKnown = false;
  await start();
  await open("wsp_1");
  expect(useRoomStore.getState().leadAgentId).toBeNull();
  leadIsKnown = true;
  await act(async () => useWorkspaceStore.setState({ workspaces: listed() as never }));
  expect(useRoomStore.getState().leadAgentId).toBe("agt_lead");
  expect(said()).toBe("command_unsupported");
  await close();
  await open("wsp_1");
  expect(said()).toBe("command_unsupported");
});

it("keeps each conversation's own, with another open while the work starts", async () => {
  await open("wsp_2");
  await act(start);
  expect(said()).toBeNull();
  await reply("@Arin look here");
  expect(said()).toBe("command_unsupported");
  await reply("go on");
  expect(said()).toBeNull();
  await close();
  await open("wsp_1");
  expect(said()).toBe("command_unsupported");
});

it("stops saying so once the person's next turn there routes", async () => {
  await start();
  await open("wsp_1");
  await reply("@Arin again");
  expect(said()).toBe("command_unsupported");
  await reply("go on");
  expect(said()).toBeNull();
});
