// A joined agent's session can end, start again, refuse an attach, or answer too late while its lane
// is read. However these fall together, the lane shows each line it said once (Orin, pli_334a290e).
import type { ConversationItem, HostMessage } from "@lervo/session-host-contract";
import { afterEach, describe, expect, it } from "vitest";

import { RoomMembers } from "../src/features/conversation/model/room-members";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { useConversationStore } from "../src/features/conversation/model/store";
import { emptyWindow, settled } from "../src/features/conversation/model/window";
import { useWorkspaceStore } from "../src/features/workspaces";
import { RequestFailure, type SessionHost } from "../src/ports";

const member = { agentId: "agt_mina", sessionId: "ses_mina" };
const { sessionId } = member;
type Listener = (message: HostMessage) => void;
type StateListener = (state: SessionHost["connection"]) => void;

/** A session host that keeps what the session said and answers one connection in order. */
class Host {
  connection: SessionHost["connection"] = "connected";
  readonly said: ConversationItem[] = [];
  private clock = 0;
  private runs = false;
  private subscribed = false;
  private stalled = false;
  private posts = 0;
  private late: HostMessage[] = [];
  private readonly listeners = new Set<Listener>();
  private readonly states = new Set<StateListener>();

  /** The time now, later at each look, which the room reads and the session's items are dated by. */
  now(): number {
    return (this.clock += 1);
  }

  start(): void {
    this.runs = true;
    useWorkspaceStore.setState({ statuses: { [sessionId]: "working" } });
  }

  /** Ends the session, and with it the attach it had. What it said stays in its index. */
  end(): void {
    this.runs = this.subscribed = false;
    useWorkspaceStore.setState({ statuses: { [sessionId]: "ended" } });
  }

  say(): void {
    if (!this.runs) return;
    const at = this.said.length + 1;
    const text = `Line ${at}.`;
    const item = {
      kind: "agent_message",
      itemId: `itm_${at}`,
      createdAtMs: this.now(),
      state: "complete",
      text,
    } as const;
    this.said.push(item);
    if (this.subscribed)
      this.answer({ kind: "conversation.appended", sessionId, sequence: at, items: [item] });
  }

  /** Ends the attach of a client that fell behind. */
  fallBehind(): void {
    if (!this.subscribed) return;
    this.subscribed = false;
    this.answer({ kind: "session.resync_required", sessionId });
  }

  /** Lets answers wait on the way, so reads time out, until `catchUp`. */
  stall(): void {
    this.stalled = true;
  }

  catchUp(): void {
    this.stalled = false;
    for (const message of this.late.splice(0)) this.tell(message);
  }

  /** Loses the connection, with its attach and what was on the way, and makes a new one. */
  reconnect(): void {
    this.subscribed = this.stalled = false;
    this.late = [];
    for (const connection of ["reconnecting", "connected"] as const) {
      this.connection = connection;
      for (const hear of this.states) hear(connection);
    }
  }

  async post(): Promise<string> {
    const requestId = `req_${(this.posts += 1)}`;
    if (this.runs) this.subscribed = true;
    else
      this.answer({
        kind: "request.failed",
        requestId,
        code: "session_not_found",
        parameters: {},
      });
    return requestId;
  }

  async request(): Promise<unknown> {
    if (this.stalled) throw new RequestFailure("request_timeout");
    if (!this.runs && this.said.length === 0) throw new RequestFailure("session_not_found");
    return {
      ...(this.runs ? {} : { stored: true }),
      kind: "conversation.page",
      requestId: "req_page",
      sessionId,
      items: [...this.said],
      hasEarlier: false,
      hasLater: false,
      throughSequence: this.said.length,
    };
  }

  async send(): Promise<void> {}

  onMessage(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onState(listener: StateListener): () => void {
    this.states.add(listener);
    return () => this.states.delete(listener);
  }

  private answer(message: HostMessage): void {
    if (this.stalled) this.late.push(message);
    else this.tell(message);
  }

  private tell(message: HostMessage): void {
    for (const listener of this.listeners) listener(message);
  }
}

const turns = async (count: number) => {
  for (let turn = 0; turn < count; turn += 1) await new Promise((done) => setTimeout(done, 0));
};

/** The IDs of the lines the lane shows, without the room's own lines on a failed read. */
function shown(): string[] {
  const lane = useRoomStore.getState().members[sessionId];
  const items = lane === undefined ? [] : settled(lane.window).items;
  return items.filter((item) => item.kind === "agent_message").map((item) => item.itemId);
}

/** What the lead said before the member joined. */
const asked = {
  kind: "user_message",
  itemId: "itm_asked",
  createdAtMs: 0,
  text: "Compare them.",
} as unknown as ConversationItem;

/** Closes the room a test opened, also after it failed: left open, it wrote into the next one's. */
let leave: () => void = () => undefined;

/** Opens a conversation that shows and is joined by the member; `arrivals` holds each arrival. */
function join(host: Host): readonly string[] {
  const window = { ...emptyWindow, items: [asked] };
  useConversationStore.setState({ sessionId: "ses_lead", window });
  const arrivals: string[] = [];
  const unsubscribe = useRoomStore.subscribe(({ arrived }, before) => {
    for (const itemId of arrived) if (!before.arrived.has(itemId)) arrivals.push(itemId);
  });
  const room = new RoomMembers(
    host as unknown as SessionHost,
    "agt_noor",
    () => true,
    () => true,
    (run) => run(),
    () => host.now(),
  );
  room.follow([member]);
  leave = () => {
    unsubscribe();
    room.close();
    useWorkspaceStore.setState({ statuses: {} });
    useRoomStore.setState(useRoomStore.getInitialState());
    useConversationStore.setState(useConversationStore.getInitialState());
  };
  return arrivals;
}

/** Numbers from 0 to `below` in an order fixed by `seed`. */
function numbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
}

const STEPS = ["start", "end", "say", "fallBehind", "stall", "catchUp", "reconnect"] as const;
const RUNS = Number(process.env["RUNS"] ?? 60);

afterEach(() => leave());

describe("a joined agent whose session ends and starts while its lane is read", () => {
  it("shows what it said after a refused attach once, as an arrival", async () => {
    const host = new Host();
    const arrivals = join(host);
    await turns(6);
    host.start();
    host.say();
    await turns(6);
    host.say();
    expect(shown()).toEqual(["itm_1", "itm_2"]);
    expect(arrivals).toEqual([`${sessionId}:itm_1`, `${sessionId}:itm_2`]);
  });

  it("brings what it said since it ended during a read, and no line again", async () => {
    const host = new Host();
    host.start();
    host.say();
    const arrivals = join(host);
    await turns(6);
    host.say();
    host.fallBehind();
    host.end();
    await turns(6);
    host.start();
    host.say();
    await turns(6);
    expect(shown()).toEqual(["itm_1", "itm_2", "itm_3"]);
    expect(arrivals.filter((itemId) => itemId.endsWith("itm_3"))).toHaveLength(1);
  });

  it("shows every line once, in order, however the steps fall together", async () => {
    for (let seed = Number(process.env["SEED"] ?? 1); seed <= RUNS; seed += 1) {
      const pick = numbers(seed * 7919);
      const host = new Host();
      const arrivals = join(host);
      const taken: string[] = [];
      for (let step = 0; step < 14; step += 1) {
        const name = STEPS[pick(STEPS.length)] ?? "say";
        taken.push(name);
        host[name]();
        await turns(pick(4));
      }
      host.catchUp();
      host.end();
      await turns(6);
      host.start();
      host.say();
      await turns(6);
      const steps = `seed ${seed}: ${taken.join(" ")}`;
      expect(shown(), steps).toEqual(host.said.map(({ itemId }) => itemId));
      expect(new Set(arrivals).size, steps).toBe(arrivals.length);
      leave();
    }
  });
});
