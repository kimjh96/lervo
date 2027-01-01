import type { HostMessage } from "@lervo/session-host-contract";

import type { ConnectionState, SessionHost } from "../../../ports";

/** Something the host said, and whether it answers what the conversation asked. */
interface Waiting {
  readonly run: () => void;
  readonly answers: boolean;
}

/**
 * The session host as a conversation that arrives hears it. While `hold` lasts, what the host says
 * waits, and `release` passes all of it on in the order it came: a row, streamed text, or a page
 * that went in as the conversation still faded in pushed up the messages the person had just begun
 * to see (ADE motion, "Changing views"; pli_d0b582e0). Answers wait with the messages, since a page
 * read past a message that still waited would take that message twice. What came after an answer
 * goes on in the next task, once the answer has been read, as it does when nothing is held. What the
 * conversation asks and sends leaves at once.
 */
export class HeldHost implements SessionHost {
  private holds = false;
  /** What waits, in the order it came. */
  private waiting: Waiting[] = [];
  /** Whether an answer was just passed on, which whoever asked has yet to read. */
  private answered = false;

  constructor(private readonly host: SessionHost) {}

  get connection(): ConnectionState {
    return this.host.connection;
  }

  hold(): void {
    this.holds = true;
  }

  release(): void {
    this.holds = false;
    this.passOn();
  }

  request(...asked: Parameters<SessionHost["request"]>): Promise<HostMessage> {
    return this.host.request(...asked).finally(() => this.reached());
  }

  post(...asked: Parameters<SessionHost["post"]>): Promise<string> {
    return this.host.post(...asked);
  }

  send(...said: Parameters<SessionHost["send"]>): Promise<void> {
    return this.host.send(...said);
  }

  onMessage(listener: (message: HostMessage) => void): () => void {
    return this.hears(listener, (heard) => this.host.onMessage(heard));
  }

  onState(listener: (state: ConnectionState) => void): () => void {
    return this.hears(listener, (heard) => this.host.onState(heard));
  }

  /** Runs `run` in the next frame, or after it once nothing is held: streamed text goes in there. */
  readonly nextFrame = (run: () => void): void => {
    requestAnimationFrame(() => this.pass(run));
  };

  /** Follows the host for `listener`, which hears nothing more once it stops, held or not. */
  private hears<Heard>(
    listener: (heard: Heard) => void,
    follow: (heard: (heard: Heard) => void) => () => void,
  ): () => void {
    let listens = true;
    const stop = follow((heard) =>
      this.pass(() => {
        if (listens) listener(heard);
      }),
    );
    return () => {
      listens = false;
      stop();
    };
  }

  private pass(run: () => void): void {
    if (this.waits()) this.waiting.push({ run, answers: false });
    else run();
  }

  /** Resolves once what came before now has been passed on. */
  private reached(): Promise<void> | undefined {
    if (!this.waits()) return undefined;
    return new Promise((resolve) => void this.waiting.push({ run: resolve, answers: true }));
  }

  private waits(): boolean {
    return this.holds || this.answered || this.waiting.length > 0;
  }

  private passOn(): void {
    while (!this.holds && !this.answered) {
      const next = this.waiting.shift();
      if (next === undefined) return;
      // A listener that throws loses what it was told, as it does while nothing is held, and no more.
      try {
        next.run();
      } catch (failure) {
        reportError(failure);
      }
      if (next.answers) this.readsAnswer();
    }
  }

  /** Lets whoever asked read the answer before what came after it goes on. */
  private readsAnswer(): void {
    this.answered = true;
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      this.answered = false;
      this.passOn();
    };
    port2.postMessage(null);
  }
}
