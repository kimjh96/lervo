// The session host refuses an attach to a session it does not run with a message of its own, after
// the shell already took the request. An interface that took the sent attach for one that holds
// followed the session never again, so a joined agent's reply stayed empty (pli_e6262afb).
import type { ConversationItem, HostMessage } from "@lervo/session-host-contract";
import { afterEach, describe, expect, it } from "vitest";

import { sendAttach } from "../src/features/conversation/model/attach";
import { RoomMembers } from "../src/features/conversation/model/room-members";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { settled } from "../src/features/conversation/model/window";
import { useWorkspaceStore } from "../src/features/workspaces";
import { RequestFailure, type SessionHost } from "../src/ports";

const member = { agentId: "agt_mina", sessionId: "ses_mina" };
const ANSWER = "Compared.";
const NOT_RUNNING = "session_not_found";
const TIMED_OUT = "request_timeout";

function reply(text: string, state: "streaming" | "complete"): ConversationItem {
  return { kind: "agent_message", itemId: "itm_1", createdAtMs: 1, state, text };
}

/** A session host that takes one connection's requests in order, as the real one does. */
class Host {
  readonly connection = "connected";
  runs = false;
  attaches = 0;
  /** Runs after the next attach was answered, so a session can start between it and its read. */
  afterAttach: () => void = () => undefined;
  /** Runs once the next read was answered, before the interface hears the answer. */
  afterRead: () => void = () => undefined;
  /** Whether answers wait on the way to the interface, so its reads time out. */
  stalled = false;
  /** Whether an index keeps what the session said, so it is read also while it does not run. */
  private kept = false;
  private late: HostMessage[] = [];
  private subscribed = false;
  private sequence = 0;
  private item: ConversationItem | null = null;
  private readonly listeners = new Set<(message: HostMessage) => void>();

  /** The session ends, and with it the attach it had. What it said stays in its index. */
  end(): void {
    this.runs = false;
    this.subscribed = false;
    this.kept = true;
  }

  /** Ends the attach of a client that fell behind. */
  fallBehind(): void {
    this.subscribed = false;
    this.tell({ kind: "session.resync_required", sessionId: member.sessionId });
  }

  /** The session starts, and its agent begins a reply. */
  start(): void {
    this.runs = true;
    this.say(reply("", "streaming"));
  }

  say(item: ConversationItem): void {
    this.item = item;
    this.sequence += 1;
    if (this.subscribed)
      this.tell({
        kind: "conversation.appended",
        sessionId: member.sessionId,
        sequence: this.sequence,
        items: [item],
      });
  }

  async post(): Promise<string> {
    this.attaches += 1;
    const requestId = `req_${this.attaches}`;
    if (this.runs) this.subscribed = true;
    else this.answer({ kind: "request.failed", requestId, code: NOT_RUNNING, parameters: {} });
    this.afterAttach();
    return requestId;
  }

  async request(): Promise<unknown> {
    const { runs, item, sequence } = this;
    this.afterRead();
    if (this.stalled) throw new RequestFailure(TIMED_OUT);
    if (!runs && !this.kept) throw new RequestFailure(NOT_RUNNING);
    return {
      ...(runs ? {} : { stored: true }),
      kind: "conversation.page",
      requestId: "req_page",
      sessionId: member.sessionId,
      items: item === null ? [] : [item],
      hasEarlier: false,
      hasLater: false,
      throughSequence: sequence,
    };
  }

  async send(): Promise<void> {}

  onMessage(listener: (message: HostMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onState(): () => void {
    return () => undefined;
  }

  get listening(): number {
    return this.listeners.size;
  }

  /** What waited on the way arrives, in order. */
  catchUp(): void {
    this.stalled = false;
    for (const message of this.late.splice(0)) this.tell(message);
  }

  private answer(message: HostMessage): void {
    if (this.stalled) this.late.push(message);
    else this.tell(message);
  }

  private tell(message: HostMessage): void {
    for (const listener of this.listeners) listener(message);
  }
}

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};
const reports = (status: "working" | "idle") =>
  useWorkspaceStore.setState({ statuses: { [member.sessionId]: status } });

function follow(host: Host): RoomMembers {
  const room = new RoomMembers(
    host as unknown as SessionHost,
    "agt_noor",
    () => true,
    () => true,
    (run) => run(),
  );
  room.follow([member]);
  return room;
}

function shown(): string | undefined {
  const lane = useRoomStore.getState().members[member.sessionId];
  const item = lane === undefined ? undefined : settled(lane.window).items[0];
  return item?.kind === "agent_message" ? item.text : undefined;
}

afterEach(() => {
  useWorkspaceStore.setState({ statuses: {} });
  useRoomStore.setState(useRoomStore.getInitialState());
});

describe("a joined agent whose session starts after its attach was refused", () => {
  it("shows the reply of a session that started after the read was refused too", async () => {
    const host = new Host();
    const room = follow(host);
    await settle();
    host.start();
    reports("working");
    await settle();
    host.say(reply(ANSWER, "complete"));
    expect(shown()).toBe(ANSWER);
    expect(host.attaches).toBe(2);
    room.close();
  });

  it("shows the reply of a session that started between the attach and the read", async () => {
    const host = new Host();
    host.afterAttach = () => {
      if (!host.runs) host.start();
    };
    const room = follow(host);
    await settle();
    host.say(reply(ANSWER, "complete"));
    expect(shown()).toBe(ANSWER);
    expect(host.attaches).toBe(2);
    room.close();
  });

  it("shows the reply of a session reported to run while the refused read was under way", async () => {
    const host = new Host();
    host.afterRead = () => {
      if (host.runs) return;
      host.start();
      reports("working");
    };
    const room = follow(host);
    await settle();
    host.say(reply(ANSWER, "complete"));
    expect(shown()).toBe(ANSWER);
    expect(host.attaches).toBe(2);
    room.close();
  });

  it("shows the reply of a session reported to run while its stored page was on its way", async () => {
    const host = new Host();
    host.end();
    host.afterRead = () => {
      if (host.runs) return;
      host.start();
      reports("working");
    };
    const room = follow(host);
    await settle();
    host.say(reply(ANSWER, "complete"));
    expect(shown()).toBe(ANSWER);
    expect(host.attaches).toBe(2);
    room.close();
  });

  it("shows the reply of a session that ended after its attach and started again", async () => {
    const host = new Host();
    host.start();
    host.afterAttach = () => {
      host.afterAttach = () => undefined;
      host.end();
    };
    const room = follow(host);
    await settle();
    host.start();
    reports("working");
    await settle();
    host.say(reply(ANSWER, "complete"));
    expect(shown()).toBe(ANSWER);
    expect(host.attaches).toBe(2);
    room.close();
  });

  it("shows the reply of a session whose attach ended before the shell said it left", async () => {
    const host = new Host();
    host.start();
    host.afterAttach = () => {
      host.afterAttach = () => undefined;
      host.fallBehind();
    };
    const room = follow(host);
    await settle();
    host.say(reply(ANSWER, "complete"));
    expect(shown()).toBe(ANSWER);
    expect(host.attaches).toBe(2);
    room.close();
  });

  it("asks a session host that holds no such session once for each time it is said to run", async () => {
    const host = new Host();
    reports("idle");
    const room = follow(host);
    await settle();
    expect(host.attaches).toBe(1);
    room.close();
    expect(host.listening).toBe(0);
  });
});

describe("a joined agent whose read timed out before its attach was refused", () => {
  it("shows the reply of a session that started after the late refusal", async () => {
    const host = new Host();
    host.stalled = true;
    const room = follow(host);
    await settle();
    host.catchUp();
    await settle();
    expect(host.attaches).toBe(1);
    // The refusal was heard, so only the room itself still listens.
    expect(host.listening).toBe(1);
    host.start();
    reports("working");
    await settle();
    host.say(reply(ANSWER, "complete"));
    expect(shown()).toBe(ANSWER);
    expect(host.attaches).toBe(2);
    room.close();
  });

  it("shows the reply of a session reported to run before the late refusal", async () => {
    const host = new Host();
    host.stalled = true;
    const room = follow(host);
    await settle();
    host.start();
    reports("working");
    await settle();
    expect(host.attaches).toBe(1);
    host.catchUp();
    await settle();
    host.say(reply(ANSWER, "complete"));
    expect(shown()).toBe(ANSWER);
    expect(host.attaches).toBe(2);
    room.close();
  });

  it("asks a slow session host once for each time the session is said to run", async () => {
    const host = new Host();
    host.stalled = true;
    reports("working");
    const room = follow(host);
    await settle();
    host.catchUp();
    await settle();
    expect(host.attaches).toBe(1);
    room.close();
  });

  it("listens for the refusal until the lane closes, and no longer", async () => {
    const host = new Host();
    host.stalled = true;
    const room = follow(host);
    await settle();
    room.close();
    expect(host.listening).toBe(0);
  });

  it("listens for no refusal once the lane closed before its attach left", async () => {
    const host = new Host();
    host.stalled = true;
    const room = follow(host);
    room.close();
    await settle();
    expect(host.attaches).toBe(1);
    expect(host.listening).toBe(0);
  });

  it("listens for the refusal of the agent's newer session alone once that one replaced it", async () => {
    const host = new Host();
    host.stalled = true;
    const room = follow(host);
    await settle();
    room.follow([{ ...member, sessionId: "ses_mina_later" }]);
    await settle();
    expect(host.attaches).toBe(2);
    // The room's own listener, and the one of the attach that has no answer yet.
    expect(host.listening).toBe(2);
    room.close();
  });

  it("listens for no refusal once a page was read after the attach", async () => {
    const host = new Host();
    host.start();
    const room = follow(host);
    await settle();
    // What is left is the room's own listener.
    expect(host.listening).toBe(1);
    room.close();
  });
});

describe("an attach", () => {
  it("is refused by its own refusal alone, and hears nothing once it is let go", async () => {
    const host = new Host();
    const client = host as unknown as SessionHost;
    const attach = {
      kind: "session.attach",
      sessionId: member.sessionId,
      afterSequence: 0,
    } as const;
    const refused = await sendAttach(client, attach);
    host.runs = true;
    const taken = await sendAttach(client, attach);
    expect([refused.refused(), taken.refused()]).toEqual([true, false]);
    refused.letGo();
    taken.letGo();
    expect(host.listening).toBe(0);
  });
});
