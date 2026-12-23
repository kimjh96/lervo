import type { ClientMessage } from "@lervo/session-host-contract";
import { afterEach, describe, expect, it } from "vitest";

import { hostKnows } from "../src/features/connection/model/update";
import { ConversationController } from "../src/features/conversation/model/controller";
import { RecentWindows } from "../src/features/conversation/model/recent";
import { useConversationStore } from "../src/features/conversation/model/store";
import {
  type HostTransport,
  SessionHostClient,
  type ShellMessage,
} from "../src/platform/session-host";
import { reachedHost } from "./reached-host";

/**
 * The shell as `host_link.rs` runs it: it takes the connect call at once, keeps what is sent, and
 * hands it over once the session host names itself.
 */
function shell() {
  let emit: (message: ShellMessage) => void = () => undefined;
  let up = false;
  const kept: ClientMessage[] = [];
  const handled: ClientMessage[] = [];
  const handle = (message: ClientMessage) => {
    handled.push(message);
    if (message.kind === "conversation.range")
      emit({
        kind: "conversation.page",
        requestId: message.requestId,
        sessionId: message.sessionId,
        items: [],
        hasEarlier: false,
        hasLater: false,
      });
    if (message.kind === "session.send")
      emit({ kind: "session.accepted", requestId: message.requestId } as ShellMessage);
  };
  const transport: HostTransport = {
    async connect(onControl) {
      emit = onControl;
      up = false;
      kept.length = 0;
    },
    async send(message) {
      if (up) handle(message);
      else kept.push(message);
    },
    replace: async () => undefined,
  };
  return {
    transport,
    of: (kind: ClientMessage["kind"]) => handled.filter((message) => message.kind === kind),
    end: () => emit({ kind: "host.disconnected" }),
    answer: (hostVersion: string) => {
      up = true;
      emit({ ...reachedHost, hostVersion });
      for (const message of kept.splice(0)) handle(message);
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("a conversation used while the shell still reaches the session host", () => {
  let close = () => undefined as void;
  afterEach(() => close());

  /** The shell and its client, taken but not answered, at launch or after another session host. */
  async function connecting(when: "launch" | "reconnection") {
    const session = shell();
    const retries: (() => void)[] = [];
    const client = new SessionHostClient(
      session.transport,
      (run) => {
        retries.push(run);
        return 0 as unknown as ReturnType<typeof setTimeout>;
      },
      { cancel: () => undefined },
    );
    client.start();
    await settle();
    if (when === "reconnection") {
      // The last session host knew less than the one that answers next.
      session.answer("0.27.12");
      session.end();
      retries.splice(0)[0]?.();
      await settle();
    }
    const controller = new ConversationController(
      client,
      {
        workspaceId: "wsp_1",
        sessionId: "ses_1",
        pagesNameSequence: () => hostKnows(client.identity, "pageSequence"),
      },
      (run) => run(),
      new RecentWindows(),
    );
    close = () => controller.close();
    void controller.open();
    await settle();
    return { session, controller };
  }

  for (const when of ["launch", "reconnection"] as const) {
    it(`opens without a failure and reads by the version that answers, at ${when}`, async () => {
      const { session } = await connecting(when);
      expect(useConversationStore.getState().error).toBeNull();
      session.answer("0.27.14");
      await settle();
      expect(useConversationStore.getState().error).toBeNull();
      expect(session.of("conversation.range")).toMatchObject([{ withSequence: true }]);
    });

    it(`sends a reply once the session host answers, at ${when}`, async () => {
      const { session, controller } = await connecting(when);
      const sending = controller.send("Go on");
      await settle();
      expect(session.of("session.send")).toEqual([]);
      session.answer("0.27.14");
      await sending;
      expect(session.of("session.send")).toMatchObject([{ text: "Go on" }]);
    });
  }
});
