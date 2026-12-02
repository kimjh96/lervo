import {
  answersQuestions,
  interruptsTurns,
  reportsReceipts,
  reportsUsage,
  sendsImages,
  type HostedDecodedEvent,
  type HostedSentImage,
  type HostedStreamDecoder,
} from "@lervo/adapter-contract";
import { validateCoreLinkRequest } from "@lervo/session-host-contract";

import { commandAnswer, type Started } from "./core-link-commands.js";
import { decodedAnswer, shownContent, type DecodedExtras } from "./core-link-decoded-answer.js";
import { DecoderTable } from "./core-link-decoder-table.js";
import type { CoreLinkHandlers } from "./core-link-handlers.js";
import { lines } from "./core-link-lines.js";
import { ListChangeLink } from "./core-link-list-change-link.js";
import { PUSHED_AT_ONCE, TurnPushLink } from "./core-link-turn-push.js";
import { DECODER_ROOM_WAIT_MS, ROOM_RESTORE_WAIT_MS, within } from "./core-link-wait.js";
import { failedResponse, startedResponse } from "./core-link-responses.js";
import type { RoomDelivery } from "./room-delivery.js";
import { CoreLinkWork } from "./core-link-work.js";
import { coreLinkRooms } from "./core-link-rooms.js";
import { type RoomLink, type RoomOutput, roomReads } from "./room-link.js";
import { roomTranscriptContent } from "./room-transcript-content.js";
import { TurnUsageQueue } from "./core-link-usage-queue.js";

/** Decoders open at once. Each belongs to one native session of the session host. */
export const MAX_OPEN_DECODERS = 256;
/**
 * Usage records an unnamed decoder holds until the session host names its session. Past this,
 * the oldest are dropped and counted with the queue's drops, never lost silently.
 */
export const MAX_PENDING_TURN_USAGE = 256;

type Request = { kind: string; id: number } & Record<string, unknown>;

export type { CoreLinkHandlers } from "./core-link-handlers.js";

/** Why the core link ended. `message_invalid` means the session host sent a malformed line. */
export type CoreLinkEnd = "input_closed" | "message_invalid";

/**
 * The resident Lervo process's side of the core link (core-link protocol). It reads one request
 * per line, validates it against the contract, and answers each by its `id`. Commands run
 * concurrently; decoder requests are handled at once, in order, so a decoder's state follows
 * the provider's stream exactly. A routed decoder's opening is answered once its room is read.
 */
export class CoreLinkServer {
  private readonly decoders = new DecoderTable();
  private readonly pending = new Set<Promise<void>>();
  private readonly rooms: RoomLink;
  private readonly changes: ListChangeLink;
  private readonly turns: TurnPushLink;
  /** The records of work and the turns they start (ADR-0700). */
  private readonly work: CoreLinkWork;
  readonly usage: TurnUsageQueue;

  constructor(
    private readonly handlers: CoreLinkHandlers,
    private readonly write: (line: string) => void,
  ) {
    this.usage = new TurnUsageQueue((sessionId, accounting, usage) =>
      this.handlers.recordTurnUsage(sessionId, accounting, usage),
    );
    this.changes = new ListChangeLink(handlers.watchListChanges, write);
    this.work = new CoreLinkWork(handlers.workLink, (task) => this.wait(task));
    this.turns = new TurnPushLink(this.work.watchTurns(), write);
    this.rooms = coreLinkRooms(handlers, (task) => this.wait(task));
  }

  /** Serves until the input ends or a malformed line arrives, then lets running commands finish. */
  async serve(input: AsyncIterable<Uint8Array | string>): Promise<CoreLinkEnd> {
    let end: CoreLinkEnd = "input_closed";
    // What the process before this one left is read before the first request, so a turn that
    // ends at once finds the answer it owes. The wait is bounded: a file that cannot be read
    // never holds the link, and the room then starts from nothing, as it did before.
    await within(this.rooms.restored, ROOM_RESTORE_WAIT_MS);
    for await (const line of lines(input)) {
      if (line === null || !this.receive(line)) {
        end = "message_invalid";
        break;
      }
    }
    this.changes.stop();
    this.turns.stop();
    await Promise.allSettled([...this.pending]);
    await this.usage.idle();
    return end;
  }

  private receive(line: string): boolean {
    let request: unknown;
    try {
      request = JSON.parse(line);
    } catch {
      return false;
    }
    // The contract's standalone validator, compiled at build time from the core-link document.
    if (!validateCoreLinkRequest(request)) return false;
    this.handle(request as Request);
    return true;
  }

  private handle(request: Request): void {
    switch (request.kind) {
      case "core.command":
        this.command(request);
        return;
      case "core.open":
        this.track(request.id, () =>
          this.handlers.openWorkspace(
            request.workspaceId as string,
            request.mode as "native" | "cli" | undefined,
          ),
        );
        return;
      case "decoder.open":
        this.openDecoder(request);
        return;
      case "transcript.read":
        this.page(request);
        return;
      case "changes.watch":
        this.respond(request.id, () => this.changes.watching());
        return;
      case "turns.watch":
      case "turns.report":
        this.respond(request.id, () => this.turns.answer(request));
        return;
      case "session.stopped":
        // The session host stopped the provider itself, so the turn's end says it was stopped.
        for (const decoder of this.decoders.ofSession(request.sessionId as string))
          if (interruptsTurns(decoder)) decoder.interrupt();
        this.respond(request.id, () => this.work.stopped(request.sessionId as string));
        return;
      case "session.exited":
        this.decoders.sessionExited(request.sessionId as string);
        this.rooms.exited(request.sessionId as string);
        this.work.exited(request.sessionId as string);
        this.respond(request.id, () =>
          this.handlers.recordSessionExit(
            request.sessionId as string,
            request.exitCode as number | null,
          ),
        );
        return;
      default:
        this.decode(request);
    }
  }

  /** Commands that start work answer with a launch; list commands answer with their result. */
  private command(request: Request): void {
    const arguments_ = (request.arguments ?? {}) as Record<string, unknown>;
    const answer = commandAnswer(this.handlers, request.command as string, arguments_, this.rooms);
    if (answer.kind === "result") {
      this.respond(request.id, answer.run);
      return;
    }
    // A joined agent's session is one more place its conversation's mentions reach.
    const joins = request.command === "room.join";
    if (joins) this.rooms.joining(arguments_);
    this.track(request.id, async () => {
      const started = await answer.run();
      if (joins) this.rooms.joined();
      return started;
    });
  }

  private page(request: Request): void {
    const task = this.handlers
      .readTranscript(
        request.workspaceId as string,
        request.offset as number,
        request.limit as number,
      )
      .then(
        (page) =>
          this.write(
            JSON.stringify({
              kind: "transcript.page",
              id: request.id,
              complete: page.complete,
              items: page.items.map((item) => ({
                // Only what the contract names: an item's turn-end mark stays in the core.
                createdAtMs: item.createdAtMs,
                content: shownContent(
                  roomTranscriptContent(item.content, request.peerOrigin === true),
                  this.handlers.annotate,
                ),
              })),
            }),
          ),
        (error: unknown) => this.fail(request.id, error),
      );
    this.wait(task);
  }

  /** Keeps `task` among the work the link lets finish before it ends. */
  private wait(task: Promise<void>): void {
    this.pending.add(task);
    void task.finally(() => this.pending.delete(task));
  }

  private respond(id: number, run: () => Promise<object>): void {
    const task = run().then(
      (result) => this.write(JSON.stringify({ kind: "core.result", id, result })),
      (error: unknown) => this.fail(id, error),
    );
    this.wait(task);
  }

  private track(id: number, run: () => Promise<Started>): void {
    const task = run().then(
      (started) => this.answer(started, id),
      (error: unknown) => this.fail(id, error),
    );
    this.wait(task);
  }

  private answer(started: Started, id: number): void {
    this.write(JSON.stringify(startedResponse(started, id)));
  }

  private fail(id: number, error: unknown): void {
    this.write(JSON.stringify(failedResponse(id, error)));
  }

  /** Forgets a decoder that serves nothing more, with what the room and the usage held of it. */
  private release(decoderId: string): void {
    this.rooms.closed(decoderId, this.decoders.close(decoderId));
  }

  /**
   * Names the session a decoder serves, and releases the decoders of the session's earlier runs.
   * Settles once the session's conversation is known, or is null when the decoder routes nothing.
   */
  private name(decoderId: string, request: Request): Promise<void> | null {
    const sessionId = request.sessionId as string;
    const earlier = this.decoders.name(decoderId, sessionId);
    const known = this.rooms.opened(decoderId, sessionId, ...roomReads(request));
    for (const other of earlier) this.release(other);
    return known;
  }

  private openDecoder(request: Request): void {
    const decoderId = request.decoderId as string;
    if (this.decoders.get(decoderId) === undefined && this.decoders.size >= MAX_OPEN_DECODERS) {
      // At the bound, the decoder of a session whose process ended makes room.
      const spare = this.decoders.spare();
      if (spare === null) {
        this.fail(request.id, { code: "decoder_limit_reached" });
        return;
      }
      this.release(spare);
    }
    try {
      // Recorded only once the open succeeds, so a refused open leaves no reads behind.
      const reads = {
        background: request.background === true,
        activity: request.activity === true,
      };
      const existing = this.decoders.get(decoderId);
      if (
        existing !== undefined &&
        typeof request.sessionId === "string" &&
        this.decoders.sessionOf(decoderId) === undefined
      ) {
        // The session host names a decoder it opened unnamed: keep it, and record the turns it
        // already decoded. Their coordinates are deterministic, so nothing counts twice.
        const known = this.name(decoderId, request);
        const pending = this.decoders.takeUsage(decoderId);
        if (pending.length > 0 && reportsUsage(existing))
          this.usage.push(request.sessionId, existing.usageAccounting(), pending);
        this.decoders.setReads(decoderId, reads);
        this.openedOnce(request, known);
        return;
      }
      this.decoders.open(decoderId, this.handlers.createDecoder(request.provider as string));
      const known = typeof request.sessionId === "string" ? this.name(decoderId, request) : null;
      this.decoders.setReads(decoderId, reads);
      this.openedOnce(request, known);
    } catch (error) {
      this.fail(request.id, error);
    }
  }

  /**
   * Answers a decoder's opening; a routed one once its conversation is known, at most
   * {@link DECODER_ROOM_WAIT_MS} later. The session host sends the decoder's first request only
   * after this answer, so a turn that ends at once is routed, as is one a restart's reopening
   * sends again. Other requests are answered meanwhile.
   */
  private openedOnce(request: Request, known: Promise<void> | null): void {
    const decoder = this.decoders.get(request.decoderId as string);
    const stops = request.stopInput === true && decoder !== undefined && interruptsTurns(decoder);
    const extras = stops ? { stopInput: Buffer.from(decoder.stopInput()).toString("base64") } : {};
    const answer = () => this.decoded(request.id, [], extras);
    if (known === null) answer();
    else this.wait(within(known, DECODER_ROOM_WAIT_MS).then(answer));
  }

  private decode(request: Request): void {
    const decoderId = request.decoderId as string;
    const decoder = this.decoders.use(decoderId);
    if (request.kind === "decoder.close") {
      // A decoder the process no longer knows closes as any other does.
      this.release(decoderId);
      this.decoded(request.id, []);
      return;
    }
    if (decoder === undefined) {
      this.fail(request.id, { code: "decoder_not_found" });
      return;
    }
    if (request.kind === "decoder.send") {
      const text = request.text as string;
      const images = request.images as readonly HostedSentImage[] | undefined;
      let sent: ReturnType<HostedStreamDecoder["send"]>;
      if (images === undefined) sent = decoder.send(text);
      else if (sendsImages(decoder)) sent = decoder.sendWithImages(text, images);
      else {
        this.fail(request.id, { code: "images_unsupported" });
        return;
      }
      const sessionId = this.decoders.sessionOf(decoderId);
      const deliveryId = request.deliveryId as string | undefined;
      this.work.sent(sessionId, deliveryId, text);
      const shown = this.rooms.sent(decoderId, sessionId, deliveryId, sent.events);
      this.decoded(request.id, shown, { input: Buffer.from(sent.input).toString("base64") });
      return;
    }
    if (request.kind === "decoder.answer") {
      if (!answersQuestions(decoder)) {
        this.fail(request.id, { code: "questions_unsupported" });
        return;
      }
      const answered = decoder.answer(
        request.requestId as string,
        request.answers as Record<string, string>,
      );
      if (answered.input.length === 0) {
        this.fail(request.id, { code: "question_not_open" });
        return;
      }
      this.decoded(request.id, answered.events, {
        input: Buffer.from(answered.input).toString("base64"),
      });
      return;
    }
    if (request.kind === "decoder.interrupt") {
      if (!interruptsTurns(decoder)) {
        this.fail(request.id, { code: "interrupt_unsupported" });
        return;
      }
      this.work.interrupted(this.decoders.sessionOf(decoderId));
      const stopping = decoder.interrupt();
      this.decoded(request.id, stopping.events, {
        input: Buffer.from(stopping.input).toString("base64"),
      });
      return;
    }
    const output = decoder.output(Buffer.from(request.data as string, "base64"));
    // What the provider repeated proves which deliveries reached it, before the room goes on.
    if (reportsReceipts(decoder)) {
      const texts = decoder.takeReceived();
      this.rooms.received(this.decoders.sessionOf(decoderId), texts);
    }
    const background = this.decoders.takeBackground(decoderId);
    const activity = this.decoders.takeActivity(decoderId);
    const session = this.decoders.sessionOf(decoderId);
    const due = this.work.due(session, decoder, output, background);
    const routed = this.rooms.output(decoderId, session, output);
    const replies = answersQuestions(decoder) ? decoder.takeReplies() : new Uint8Array();
    const input = replies.length === 0 ? undefined : Buffer.from(replies).toString("base64");
    const answer = (room: RoomOutput, turns: readonly RoomDelivery[] = []) =>
      this.decoded(request.id, [...this.work.lines(session), ...room.events], {
        input,
        deliveries: [...(room.deliveries ?? []), ...turns].slice(0, PUSHED_AT_ONCE),
        background,
        activity,
      });
    // The end of a delivered turn is answered once its claim is written. The session host
    // sends a decoder's next request only after this answer, so the decoder's order holds.
    if (routed.settled === undefined && due === null) answer(routed);
    else this.wait(CoreLinkWork.answered(routed, output, due).then((both) => answer(...both)));
    // Usage leaves the decoder after the events are answered: to the queue for a named session,
    // and held, bounded, for one the session host has not named yet.
    if (!reportsUsage(decoder)) return;
    const usage = decoder.takeUsage();
    if (usage.length === 0) return;
    const sessionId = this.decoders.sessionOf(decoderId);
    if (sessionId !== undefined) {
      this.usage.push(sessionId, decoder.usageAccounting(), usage);
      return;
    }
    this.usage.dropped += this.decoders.holdUsage(decoderId, usage, MAX_PENDING_TURN_USAGE);
  }

  private decoded(id: number, events: readonly HostedDecodedEvent[], extras?: DecodedExtras): void {
    this.write(decodedAnswer(id, events, this.handlers.annotate, extras));
  }
}
