import type { HostMessage } from "@lervo/session-host-contract";

import type { ConnectionState, SessionHost } from "../../../ports";

/**
 * The session host as a conversation that arrives hears it. While `hold` lasts, what the host says
 * waits, and `release` passes all of it on in the order it came: a row, streamed text, or a page
 * that went in as the conversation still faded in pushed up the messages the person had just begun
 * to see (ADE motion, "Changing views"; pli_d0b582e0). Answers wait with the messages, since a page
 * read past a message that still waited would take that message twice. What the conversation asks
 * and sends leaves at once.
 */
export class HeldHost implements SessionHost {
  /** What waits, in the order it came; null while nothing is held. */
  private waiting: (() => void)[] | null = null;

  constructor(private readonly host: SessionHost) {}

  get connection(): ConnectionState {
    return this.host.connection;
  }

  hold(): void {
    this.waiting ??= [];
  }

  release(): void {
    const waited = this.waiting ?? [];
    this.waiting = null;
    for (const pass of waited) pass();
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
    if (this.waiting === null) run();
    else this.waiting.push(run);
  }

  /** Resolves once what came before now has been passed on. */
  private reached(): Promise<void> | undefined {
    const { waiting } = this;
    return waiting === null ? undefined : new Promise((resolve) => void waiting.push(resolve));
  }
}
