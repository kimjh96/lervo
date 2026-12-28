// The prompts the context server could not take when they arrived, for the moment they may wait.
// A prompt declined at once got the cached base, or ran in its own process, although a slot was
// often free within that moment. The launcher already waits half a second for `A` after it
// connects, so a prompt can wait here without any deadline growing: this module holds the
// connection unread, offers it to each slot that becomes free, the one that waited longest first,
// and gives it back when its time is over.
import type { Socket } from "node:net";

import type { TerminalContextRequest } from "./terminal-context-request.js";

/**
 * How long a prompt waits for a slot. The launcher gives up 500 ms after it connected; the rest is
 * for its request to arrive and for `A` to reach it on a loaded computer.
 */
const PROMPT_SLOT_WAIT_MILLISECONDS = 350;

/** A connection whose request was read and checked, with the bytes that came after the request. */
export interface TerminalContextArrival {
  socket: Socket;
  request: TerminalContextRequest;
  rest: Buffer;
}

interface WaitingPrompt {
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

export function terminalContextWaitingPrompts(input: {
  /** Gives the prompt to a free slot; false when none is free. */
  place: (arrival: TerminalContextArrival) => boolean;
  /** The prompt's time is over with no slot free. */
  expired: (arrival: TerminalContextArrival) => void;
  now: () => number;
}): {
  /** Holds a prompt until a slot takes it, its time is over, or its client leaves. */
  wait: (arrival: TerminalContextArrival) => void;
  /** A slot may be free: offers it to the prompts that wait. */
  slotFreed: () => void;
} {
  /** The prompt that waited longest is first. */
  const waiting: WaitingPrompt[] = [];
  const forget = (prompt: WaitingPrompt) => {
    const index = waiting.indexOf(prompt);
    if (index !== -1) waiting.splice(index, 1);
    clearTimeout(prompt.timer);
    prompt.release();
  };
  const expire = (prompt: WaitingPrompt) => {
    forget(prompt);
    input.expired(prompt.arrival);
  };
  return {
    wait(arrival) {
      const prompt: WaitingPrompt = {
        arrival,
        until: input.now() + PROMPT_SLOT_WAIT_MILLISECONDS,
        timer: setTimeout(() => expire(prompt), PROMPT_SLOT_WAIT_MILLISECONDS),
        release: holdUnread(arrival.socket, () => forget(prompt)),
      };
      waiting.push(prompt);
    },
    slotFreed() {
      for (let first = waiting[0]; first !== undefined; first = waiting[0]) {
        const prompt = first;
        if (prompt.arrival.socket.destroyed) {
          forget(prompt);
          continue;
        }
        // A busy event loop runs timers late, and this client has stopped waiting by then.
        if (input.now() >= prompt.until) {
          expire(prompt);
          continue;
        }
        waiting.shift();
        prompt.release();
        if (input.place(prompt.arrival)) {
          clearTimeout(prompt.timer);
          continue;
        }
        // No slot after all: it keeps its place and its time, and those behind it find none either.
        prompt.release = holdUnread(prompt.arrival.socket, () => forget(prompt));
        waiting.unshift(prompt);
        return;
      }
    },
  };
}
