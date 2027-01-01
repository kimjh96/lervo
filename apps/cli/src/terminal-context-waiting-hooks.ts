// The hooks the context server could not take when they arrived, for the moment they may wait. A hook
// declined at once got the cached base, or started in its own process, although a slot was often
// free within that moment; on a loaded computer such a process can pass the provider's own limit.
// The launcher already waits half a second for `A` after it connects, so a hook can wait here
// without any deadline growing: this module holds the connection unread, offers it to each slot
// that becomes free, and gives it back when its time is over. A prompt goes before any other hook,
// because a person waits for it and a declined one loses its prepared context; among the prompts,
// and among the others, the one that waited longest is first.
import type { Socket } from "node:net";

import type { TerminalContextRequest } from "./terminal-context-request.js";

/**
 * How long a hook waits for a slot. The launcher gives up 500 ms after it connected; the rest is
 * for its request to arrive and for `A` to reach it on a loaded computer.
 */
const SLOT_WAIT_MILLISECONDS = 350;

/** A connection whose request was read and checked, with the bytes that came after the request. */
export interface TerminalContextArrival {
  socket: Socket;
  request: TerminalContextRequest;
  rest: Buffer;
}

interface WaitingHook {
  arrival: TerminalContextArrival;
  /** The clock's time from which its client no longer waits. */
  until: number;
  timer: NodeJS.Timeout;
  /** Stops holding the connection. */
  release: () => void;
}

/**
 * Leaves the connection's bytes unread for whichever process serves it, while still noticing a
 * client that left, which runs `gone`. The returned function stops both.
 */
function holdUnread(socket: Socket, gone: () => void): () => void {
  // A `readable` listener stops the flow, so nothing past the stream's own buffer is read.
  const look = () => void socket.read(0);
  socket.on("readable", look);
  socket.once("close", gone);
  return () => {
    socket.off("readable", look);
    socket.off("close", gone);
    socket.resume();
  };
}

export function terminalContextWaitingHooks(input: {
  /** Gives the hook to a free slot; false when none is free. */
  place: (arrival: TerminalContextArrival) => boolean;
  /** The hook's time is over with no slot free. */
  expired: (arrival: TerminalContextArrival) => void;
  now: () => number;
}): {
  /** Holds a hook until a slot takes it, its time is over, or its client leaves. */
  wait: (arrival: TerminalContextArrival) => void;
  /** A slot may be free: offers it to the hooks that wait. */
  slotFreed: () => void;
} {
  /** In the order they arrived. */
  const waiting: WaitingHook[] = [];
  const next = () => waiting.find(({ arrival }) => arrival.request.kind === "prompt") ?? waiting[0];
  const forget = (hook: WaitingHook) => {
    const index = waiting.indexOf(hook);
    if (index !== -1) waiting.splice(index, 1);
    clearTimeout(hook.timer);
    hook.release();
  };
  const expire = (hook: WaitingHook) => {
    forget(hook);
    input.expired(hook.arrival);
  };
  return {
    wait(arrival) {
      const hook: WaitingHook = {
        arrival,
        until: input.now() + SLOT_WAIT_MILLISECONDS,
        timer: setTimeout(() => expire(hook), SLOT_WAIT_MILLISECONDS),
        release: holdUnread(arrival.socket, () => forget(hook)),
      };
      waiting.push(hook);
    },
    slotFreed() {
      for (let first = next(); first !== undefined; first = next()) {
        const hook = first;
        if (hook.arrival.socket.destroyed) {
          forget(hook);
          continue;
        }
        // A busy event loop runs timers late, and this client has stopped waiting by then.
        if (input.now() >= hook.until) {
          expire(hook);
          continue;
        }
        const at = waiting.indexOf(hook);
        waiting.splice(at, 1);
        hook.release();
        if (!input.place(hook.arrival)) {
          // No slot after all: it keeps its place and its time, and the others find none either.
          hook.release = holdUnread(hook.arrival.socket, () => forget(hook));
          waiting.splice(at, 0, hook);
          return;
        }
        clearTimeout(hook.timer);
      }
    },
  };
}
