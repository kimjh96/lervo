import {
  answersQuestions,
  interruptsTurns,
  reportsUsage,
  sendsImages,
  type HostedDecodedContent,
  type HostedDecodedEvent,
  type HostedSentImage,
  type HostedStreamDecoder,
} from "@lervo/adapter-contract";
import { validateCoreLinkRequest } from "@lervo/session-host-contract";

import { commandAnswer, type Started } from "./core-link-commands.js";
import { DecoderTable } from "./core-link-decoder-table.js";
import type { CoreLinkHandlers } from "./core-link-handlers.js";
import { lines } from "./core-link-lines.js";
import { ListChangeLink } from "./core-link-list-change-link.js";
import { DECODER_ROOM_WAIT_MS, ROOM_RESTORE_WAIT_MS, within } from "./core-link-wait.js";
import { failedResponse, startedResponse } from "./core-link-responses.js";
import { RoomLink, type RoomOutput, roomReads } from "./room-link.js";
import { roomTranscriptContent } from "./room-transcript-content.js";
import type { RoomDelivery } from "./room-router.js";
import { TurnUsageQueue } from "./core-link-usage-queue.js";
import { withoutShellOutput } from "./lervo-command-detail.js";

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
  readonly usage: TurnUsageQueue;

  constructor(
    private readonly handlers: CoreLinkHandlers,
    private readonly write: (line: string) => void,
  ) {
    this.usage = new TurnUsageQueue((sessionId, accounting, usage) =>
      this.handlers.recordTurnUsage(sessionId, accounting, usage),
    );
    this.changes = new ListChangeLink(handlers.watchListChanges, write);
    this.rooms = new RoomLink(
      handlers.loadRoomContext,
      (task) => this.wait(task),
      handlers.pendingStarts,
      undefined,
      handlers.recordRoomEvents,
      handlers.writeConversationNote,
      handlers.pendingSends === undefined || handlers.settleSend === undefined
        ? undefined
        : {
            load: handlers.pendingSends,
            settle: handlers.settleSend,
            ...(handlers.noteOwnerTurn === undefined ? {} : { ownerSpoke: handlers.noteOwnerTurn }),
          },
      handlers.roomRouting === undefined || handlers.readDeliveredTurn === undefined
        ? undefined
        : { file: handlers.roomRouting, readTurn: handlers.readDeliveredTurn },
      handlers.turnChecks,
      handlers.takeCommitmentNotices === undefined
        ? undefined
        : (agentId, workspaceId) => handlers.takeCommitmentNotices!(agentId, workspaceId),
    );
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
      case "session.exited":
        this.decoders.sessionExited(request.sessionId as string);
        this.rooms.exited(request.sessionId as string);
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
                content: this.annotated(
                  roomTranscriptContent(item.content, request.peerOrigin === true),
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
        this.openedOnce(request.id, known);
        return;
      }
      this.decoders.open(decoderId, this.handlers.createDecoder(request.provider as string));
      const known = typeof request.sessionId === "string" ? this.name(decoderId, request) : null;
      this.openedOnce(request.id, known);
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
  private openedOnce(id: number, known: Promise<void> | null): void {
    if (known === null) this.decoded(id, []);
    else this.wait(within(known, DECODER_ROOM_WAIT_MS).then(() => this.decoded(id, [])));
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
      const shown = this.rooms.sent(
        decoderId,
        this.decoders.sessionOf(decoderId),
        request.deliveryId as string | undefined,
        sent.events,
      );
      this.decoded(request.id, shown, Buffer.from(sent.input).toString("base64"));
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
      this.decoded(request.id, answered.events, Buffer.from(answered.input).toString("base64"));
      return;
    }
    if (request.kind === "decoder.interrupt") {
      if (!interruptsTurns(decoder)) {
        this.fail(request.id, { code: "interrupt_unsupported" });
        return;
      }
      const stopping = decoder.interrupt();
      this.decoded(request.id, stopping.events, Buffer.from(stopping.input).toString("base64"));
      return;
    }
    const output = decoder.output(Buffer.from(request.data as string, "base64"));
    const routed = this.rooms.output(decoderId, this.decoders.sessionOf(decoderId), output);
    const replies = answersQuestions(decoder) ? decoder.takeReplies() : new Uint8Array();
    const input = replies.length === 0 ? undefined : Buffer.from(replies).toString("base64");
    const answer = (room: RoomOutput) =>
      this.decoded(request.id, room.events, input, room.deliveries);
    // The end of a delivered turn is answered once its claim is written. The session host
    // sends a decoder's next request only after this answer, so the decoder's order holds.
    if (routed.settled === undefined) answer(routed);
    else this.wait(routed.settled.then(answer, () => answer({ events: output })));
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

  private decoded(
    id: number,
    events: readonly HostedDecodedEvent[],
    input?: string,
    deliveries?: readonly RoomDelivery[],
  ): void {
    this.write(
      JSON.stringify({
        kind: "decoder.decoded",
        id,
        events: events.map((event) =>
          event.kind === "item" || event.kind === "start"
            ? { ...event, content: this.annotated(event.content) }
            : event,
        ),
        ...(input === undefined ? {} : { input }),
        ...(deliveries === undefined || deliveries.length === 0 ? {} : { deliveries }),
      }),
    );
  }

  /** The item as the session host receives it: annotated, and never with a shell output. */
  private annotated(content: HostedDecodedContent): HostedDecodedContent {
    return withoutShellOutput(this.handlers.annotate?.(content) ?? content);
  }
}
