// A first instruction whose mentioned agent could not join (Lervo ADE rooms, "Routing"): the work
// exists by then, so its conversation opens and says who lacks the instruction. The start, the
// routing, and the outbox are the app's own; only the conversation's pane is not. What the reply
// card says of it is checked where it is drawn (`scripts/reply-sending-checks.mjs`).
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { lacking } from "../src/features/conversation/model/outgoing-reply";
import { outboxFor } from "../src/features/conversation/model/outboxes";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import type { ConversationPane } from "../src/features/conversation/view/ConversationPane/ConversationPane";
import { WorkspaceConversation } from "../src/features/conversation/view/WorkspaceConversation/WorkspaceConversation";
import { startWork } from "../src/features/start/model/start";
import { useStartStore } from "../src/features/start/model/store";
import { surfaceOf } from "../src/features/start/model/surface";
import { useWorkspaceStore } from "../src/features/workspaces";
import {
  type Adapters,
  AdaptersProvider,
  type Drafts,
  RequestFailure,
  type SessionHost,
} from "../src/ports";
import { emptyPage } from "./empty-page";
import { everyMessage } from "./every-message";
import { lentImages, noImages, storedDrafts, wordsIn } from "./stored-drafts";

type Pane = Parameters<typeof ConversationPane>[0];

const pane = vi.hoisted(() => ({ props: null as unknown }));
vi.mock("../src/features/conversation/view/ConversationPane/ConversationPane", () => ({
  ConversationPane: (props: unknown) => {
    pane.props = props;
    return null;
  },
}));

const PICTURE = { mediaType: "image/png", data: "iVBO", width: 8, height: 8 } as const;
const CARD = "reply:wsp_1";
const TEXT = "@all split this";

/** The agent that leads the work, or none. */
let leads: string | null = "agt_lead";
const listed = () => [{ workspaceId: "wsp_1", agentId: leads, sessions: [] }];

/** What reached each agent, with how many images, in order. */
let got: string[] = [];
/** The agents that cannot join, and whether the lists load. */
let refuses = new Set<string>();
let lists = true;
/** Whom the core routes the instruction to. */
let mentioned: string[] = [];
/** Why the core refuses to hire the proposed Product Owner; null hires it. */
let hireRefusal: string | null = null;
/** Whether the core can say whom a turn mentions. */
let routes = true;
/** Runs as an agent is asked to join, before it has the instruction. */
let joining: (agentId: string) => Promise<void> | void = () => undefined;

const commands = {
  run: async (name: string, input: Record<string, never>) => {
    const images = (input as { images?: unknown[] } | undefined)?.images?.length ?? 0;
    if (name === "workspace.start") {
      got.push(`start ${images}`);
      return { workspaceId: "wsp_1" };
    }
    if (name === "agent.hire" && hireRefusal !== null) throw new RequestFailure(hireRefusal);
    if (name === "room.route" && !routes) throw new RequestFailure("command_unsupported");
    if (name === "room.route") return { agents: mentioned };
    if (name === "room.join") {
      const { agentId } = input as { agentId: string };
      await joining(agentId);
      if (refuses.has(agentId)) throw new RequestFailure("application_timeout");
      got.push(`${agentId} ${images}`);
      return { sessionId: `ses_${agentId}` };
    }
    if (!lists) throw new RequestFailure("application_timeout");
    return { workspaces: listed(), repositories: [], commands: ["room.route"] };
  },
};
const host = {
  connection: "connected",
  post: async () => undefined,
  request: async (request: { kind: string }) => {
    if (request.kind === "session.send") got.push("its own session");
    return { items: [], hasEarlier: false, hasLater: false };
  },
  send: async () => undefined,
  onMessage: () => () => undefined,
  onState: () => () => undefined,
} as unknown as SessionHost;

let root: Root | null = null;
let drafts: Drafts;

beforeEach(() => {
  got = [];
  refuses = new Set(["agt_juno"]);
  lists = true;
  mentioned = ["agt_remi", "agt_juno"];
  hireRefusal = null;
  leads = "agt_lead";
  routes = true;
  joining = () => undefined;
  drafts = storedDrafts();
  useWorkspaceStore.setState({ advertisedCommands: ["room.route"] });
});

afterEach(async () => {
  await close();
  vi.unstubAllGlobals();
  for (const store of [useWorkspaceStore, useRoomStore, useStartStore])
    store.setState(store.getInitialState() as never);
});

const start = (instruction = TEXT, participants = ["agt_lead", "agt_remi", "agt_juno"]) =>
  startWork(
    { commands: commands as never, drafts },
    {
      ...useStartStore.getInitialState().draft,
      repository: "/repo",
      instruction,
      participants,
    },
    "web",
    [PICTURE] as never,
    [],
    true,
    lentImages(drafts, [PICTURE]),
  );

/** Opens the conversation, and the reply card as its pane draws it. */
async function open(): Promise<void> {
  const adapters = {
    host,
    commands,
    drafts,
    images: { prepare: async () => PICTURE },
    files: { watchDrags: () => () => undefined },
    replacement: { identity: { hostVersion: "99.0.0" }, onIdentity: () => () => undefined },
  } as unknown as Adapters;
  root = createRoot(emptyPage());
  await act(async () =>
    root?.render(
      createElement(AdaptersProvider, {
        value: adapters,
        children: createElement(
          IntlProvider,
          { locale: "en", messages: everyMessage },
          createElement(WorkspaceConversation, { workspaceId: "wsp_1", sessionId: "ses_1" }),
        ),
      }),
    ),
  );
  const outbox = outboxFor(drafts, (pane.props as Pane).draftKey);
  await act(async () => outbox.connect({ send: (pane.props as Pane).onSend!, check: undefined }));
}

async function close(): Promise<void> {
  await act(async () => root?.unmount());
  root = null;
}

/** What is stored now, as an app that ends at once leaves it to its next start. */
function killed(): Drafts {
  const { words, images } = (drafts as ReturnType<typeof storedDrafts>).stored;
  return storedDrafts({ words: new Map(words), images: new Map(images) });
}

const waiting = () => outboxFor(drafts, CARD).store.getState().replies;
/** Presses Try again under the reply card. */
const again = () =>
  act(async () => {
    outboxFor(drafts, CARD).retry(waiting()[0]!.key);
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

it("opens the work instead of the start screen, with nothing to send again there", async () => {
  await start();
  expect(useWorkspaceStore.getState().selected).toBe("wsp_1");
  const { error, draft, returnedImages, pending } = useStartStore.getState();
  expect([error, draft.instruction, returnedImages]).toEqual([null, "", []]);
  expect(pending?.workspaceId).toBe("wsp_1");
  expect(got).toEqual(["start 1", "agt_remi 1"]);
});

it("keeps who lacks the instruction, with the code of the agent that could not join", async () => {
  mentioned = ["agt_remi", "agt_juno", "agt_mira"];
  await start();
  await open();
  const [reply, ...others] = waiting();
  expect(others).toEqual([]);
  expect(lacking(reply!)).toEqual(["agt_juno", "agt_mira"]);
  expect(reply).toMatchObject({ stage: "partly", text: TEXT, landed: true });
  expect(reply?.cause).toMatchObject({ failure: { code: "application_timeout" } });
});

it.each([
  ["", ["agt_remi", "agt_juno"]],
  [", also when it mentions the lead", ["agt_lead", "agt_remi", "agt_juno"]],
])("goes again to that agent alone, with its image%s", async (_, agents) => {
  mentioned = agents;
  await start();
  await open();
  await again();
  expect(waiting()).toMatchObject([{ stage: "partly" }]);
  refuses.clear();
  await again();
  expect(got).toEqual(["start 1", "agt_remi 1", "agt_juno 1"]);
  expect(waiting()).toEqual([]);
});

it("does not go to the lead again when the core no longer finds the agent", async () => {
  await start();
  await open();
  mentioned = ["agt_lead"];
  await again();
  expect(got).toEqual(["start 1", "agt_remi 1"]);
  expect(waiting()).toMatchObject([{ stage: "partly" }]);
});

it("still says so after the app ends, without a second copy in the conversation", async () => {
  await start();
  await open();
  await close();
  drafts = storedDrafts((drafts as ReturnType<typeof storedDrafts>).stored);
  await open();
  expect(waiting()).toMatchObject([{ stage: "partly", landed: true }]);
  expect(lacking(waiting()[0]!)).toEqual(["agt_juno"]);
});

it("still says so when the app ends before the conversation was ever opened", async () => {
  await start();
  drafts = killed();
  await open();
  expect(waiting()).toMatchObject([{ stage: "partly", text: TEXT, landed: true, images: 1 }]);
  expect(lacking(waiting()[0]!)).toEqual(["agt_juno"]);
  refuses.clear();
  await again();
  expect(got).toEqual(["start 1", "agt_remi 1", "agt_juno 1"]);
});

it.each([
  ["agt_remi", ["agt_remi", "agt_juno"]],
  ["agt_juno", ["agt_juno"]],
])("says who may lack it when the app ends while %s joins", async (agentId, without) => {
  refuses.clear();
  let ended: Drafts | null = null;
  joining = (id) => {
    if (id === agentId) ended = killed();
  };
  await start();
  drafts = ended!;
  await open();
  expect(waiting()).toMatchObject([{ stage: "partly", text: TEXT, landed: true }]);
  expect(lacking(waiting()[0]!)).toEqual(without);
});

it("says that an agent may lack it when the app ends before the core named any", async () => {
  let ended: Drafts | null = null;
  const run = commands.run;
  commands.run = async (name, input) => {
    if (name === "room.route") ended ??= killed();
    return run(name, input);
  };
  await start();
  commands.run = run;
  drafts = ended!;
  await open();
  expect(waiting()).toMatchObject([{ stage: "partly", text: TEXT, landed: true }]);
  refuses.clear();
  got = [];
  await again();
  expect(got).toEqual(["agt_remi 1", "agt_juno 1"]);
});

it("keeps nothing once every agent has it", async () => {
  refuses.clear();
  await start();
  expect(waiting()).toEqual([]);
  const { stored } = drafts as ReturnType<typeof storedDrafts>;
  expect([wordsIn(stored), [...stored.images]]).toEqual([[], []]);
});

it("leaves nothing stored for an instruction that mentions nobody", async () => {
  await start("Split this");
  expect(got).toEqual(["start 1"]);
  const { stored } = drafts as ReturnType<typeof storedDrafts>;
  expect([wordsIn(stored), [...stored.images]]).toEqual([[], []]);
});

describe.each([
  ["whose Product Owner could not be hired", ["hire:product-owner"], "agent_headcount_exceeded"],
  ["that no agent was chosen for", [], null],
])("work %s", (_, participants, refusal) => {
  beforeEach(() => {
    hireRefusal = refusal;
    leads = null;
  });

  it("gives every agent the instruction names it and its image", async () => {
    refuses.clear();
    await start(TEXT, participants);
    expect(got).toEqual(["start 1", "agt_remi 1", "agt_juno 1"]);
    expect(waiting()).toEqual([]);
    expect(useStartStore.getState().pending?.hireFailure).toBe(refusal);
  });

  it("names the agent that could not join", async () => {
    await start(TEXT, participants);
    await open();
    expect(waiting()).toMatchObject([{ stage: "partly", text: TEXT, landed: true }]);
    expect(waiting().map(lacking)).toEqual([["agt_juno"]]);
    refuses.clear();
    await again();
    expect(got).toEqual(["start 1", "agt_remi 1", "agt_juno 1"]);
  });

  it("gives a later reply to the agents it names, and any other to its own session", async () => {
    refuses.clear();
    await start("Split this", participants);
    await open();
    const post = (text: string) =>
      act(async () => {
        const card = { words: text, images: [], files: [] };
        outboxFor(drafts, CARD).post({ key: text, text, marks: [], card, lent: noImages });
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    await post("@all go on");
    expect(got).toEqual(["start 1", "agt_remi 0", "agt_juno 0"]);
    mentioned = [];
    await post("go on @nobody");
    expect(got.slice(3)).toEqual(["its own session"]);
  });

  it("keeps the code when the core cannot say whom the instruction names", async () => {
    routes = false;
    await start(TEXT, participants);
    expect(useRoomStore.getState().unrouted).toEqual({ wsp_1: "command_unsupported" });
  });
});

it("sends a reply posted while the agents join after them", async () => {
  refuses.clear();
  let join = () => undefined as void;
  joining = () => new Promise<void>((resolve) => (join = resolve));
  mentioned = ["agt_juno"];
  const started = start();
  await vi.waitFor(() => expect(waiting()).toMatchObject([{ stage: "going" }]));
  await open();
  const card = { words: "go on", images: [], files: [] };
  outboxFor(drafts, CARD).post({ key: "later", text: "go on", marks: [], card, lent: noImages });
  expect(got).toEqual(["start 1"]);
  await act(async () => {
    join();
    await started;
  });
  expect(got).toEqual(["start 1", "agt_juno 1", "its own session"]);
});

it("says so in a conversation that was open before the agent failed to join", async () => {
  await open();
  await act(() => start());
  expect(waiting().map(lacking)).toEqual([["agt_juno"]]);
});

it("keeps the work open when the lists cannot load after it started", async () => {
  lists = false;
  refuses.clear();
  await start();
  const { pending, error } = useStartStore.getState();
  const { selected, listFailure } = useWorkspaceStore.getState();
  expect([selected, error, listFailure]).toEqual(["wsp_1", null, "application_timeout"]);
  expect(surfaceOf(undefined, pending, undefined).kind).toBe("pending");
});
