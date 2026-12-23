import type { ClientMessage, HostMessage } from "@lervo/session-host-contract";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { RequestFailure } from "../../ports/session-host";

/** What the shell reports after each handshake, before any host message. */
export interface HostIdentified {
  readonly kind: "host.identified";
  readonly hostVersion: string;
  readonly appVersion: string;
  /** The build of the session host the shell bundles; absent or empty from an older shell. */
  readonly hostBuild?: string;
  readonly replaceable: boolean;
}

/**
 * A control message from the shell: a host message, the reached session host's identity, or the
 * end of the connection.
 */
export type ShellMessage = HostMessage | HostIdentified | { readonly kind: "host.disconnected" };

/** The shell's relay to the session host, behind an interface so tests need no Tauri. */
export interface HostTransport {
  /** Starts one connection. Messages arrive until `host.disconnected`. */
  connect(onControl: (message: ShellMessage) => void): Promise<void>;
  send(message: ClientMessage): Promise<void>;
  /** Ends the reached session host, or rejects with the shell's code. */
  replace(): Promise<void>;
}

/** The shell's signal that messages wait. It carries nothing (`src-tauri/src/inbox.rs`). */
const HOST_WAITING = "host-waiting";

/**
 * Takes one connection's messages each time the shell signals. One take runs at a time, so they
 * stay in order, and a signal during it leads to one more. Each take says how many messages
 * arrived, and the shell keeps the rest: when an answer is lost, Tauri asks the same take again
 * unseen, and it answers the same messages. A take that still fails ends the connection, and the
 * next one attaches the conversations again.
 */
function takeInTurn(
  take: (received: number) => Promise<readonly ShellMessage[]>,
  onControl: (message: ShellMessage) => void,
): () => Promise<void> {
  let received = 0;
  let taking = false;
  let signalled = false;
  let ended = false;
  const waiting = async (): Promise<readonly ShellMessage[]> => {
    try {
      const messages = await take(received);
      received += messages.length;
      return messages;
    } catch (failure) {
      console.error("lervo: host_take failed", failure);
      ended = true;
      return [{ kind: "host.disconnected" }];
    }
  };
  return async () => {
    signalled = true;
    if (taking) return;
    taking = true;
    while (signalled && !ended) {
      signalled = false;
      for (const message of await waiting()) {
        try {
          onControl(message);
        } catch (failure) {
          // One message a listener could not handle holds up none that came with it.
          reportError(failure);
        }
      }
    }
    taking = false;
  };
}

/** The transport through the Tauri shell's commands and its signal. */
export function tauriTransport(): HostTransport {
  let onWaiting: () => void = () => undefined;
  let listening: Promise<unknown> | undefined;
  const listenOnce = () =>
    (listening ??= listen(HOST_WAITING, () => onWaiting()).catch((failure: unknown) => {
      listening = undefined;
      throw failure;
    }));
  return {
    async connect(onControl) {
      const [connection] = await Promise.all([invoke<number>("host_connect"), listenOnce()]);
      const take = takeInTurn(
        (received) => invoke("host_take", { connection, received }),
        onControl,
      );
      onWaiting = () => void take();
      // What came before this window listened or knew the connection had its signal already.
      onWaiting();
    },
    send: (message) => invoke("host_send", { message }),
    replace: () =>
      invoke("host_replace").then(
        () => undefined,
        (code: unknown) => {
          throw new RequestFailure(typeof code === "string" ? code : "host_replace_failed");
        },
      ),
  };
}
