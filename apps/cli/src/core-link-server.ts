import {
  answersQuestions,
  interruptsTurns,
  reportsUsage,
  resumesTurns,
  sendsImages,
  type HostedDecodedEvent,
  type HostedSentImage,
  type HostedStreamDecoder,
} from "@lervo/adapter-contract";
import { validateCoreLinkRequest } from "@lervo/session-host-contract";

import { commandAnswer, type Started } from "./core-link-commands.js";
import { decodedAnswer, type DecodedExtras } from "./core-link-decoded-answer.js";
import { decoderReads, DecoderTable } from "./core-link-decoder-table.js";
import type { CoreLinkHandlers } from "./core-link-handlers.js";
import { lines } from "./core-link-lines.js";
import { ListChangeLink } from "./core-link-list-change-link.js";
import { PUSHED_AT_ONCE, TurnPushLink } from "./core-link-turn-push.js";
import { DECODER_ROOM_WAIT_MS, within } from "./core-link-wait.js";
import { failedResponse, startedResponse } from "./core-link-responses.js";
import type { RoomDelivery } from "./room-delivery.js";
import { CoreLinkWork, type SentIds } from "./core-link-work.js";
import { coreLinkRooms } from "./core-link-rooms.js";
import { type RoomLink, roomReads } from "./room-link.js";
import { transcriptPage } from "./core-link-transcript-page.js";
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
    this.work = new CoreLinkWork(handlers, (task) => this.wait(task));
    this.turns = new TurnPushLink(this.work.watchTurns(), write, this.work.reported);
    this.rooms = coreLinkRooms(handlers, this.work, (task) => this.wait(task));
  }

  /** Serves until the input ends or a malformed line arrives, then lets running commands finish. */
  async serve(input: AsyncIterable<Uint8Array | string>): Promise<CoreLinkEnd> {
    let end: CoreLinkEnd = "input_closed";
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
            request.carriesContinues === true,
            request.claimedSessionDigests as string[] | undefined,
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
      case "message.read":
        this.respond(request.id, () => this.work.message(request.messageId as string));
        return;
      case "session.stopped":
        // The session host stopped the provider itself, so the turn's end says it was stopped.
        for (const decoder of this.decoders.ofSession(request.sessionId as string))
          if (interruptsTurns(decoder)) decoder.interrupt();
        this.respond(request.id, () => this.work.stopped(request.sessionId as string));
        return;
      case "turns.ended":
        this.respond(request.id, () =>
          this.work.turnEnded(request.sessionId as string, request.unread === true),
        );
        return;
      case "turns.unwatch":
        this.respond(request.id, async () => this.work.unwatch());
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
      case "session.command_outgrew":
        this.respond(request.id, () =>
          this.handlers.recordOutgrownCommand(request.sessionId as string, {
            program: request.program as string,
            bytes: request.bytes as number,
            limitBytes: request.limitBytes as number,
            ended: request.ended as boolean,
          }),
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
    const joins = request.command === "room.join";
    this.track(request.id, async () => {
      const started = await answer.run();
      if (joins) this.rooms.joined();
      return started;
    });
  }

  private page(request: Request): void {
    const task = this.handlers
      .readTranscript(request.workspaceId as string, {
        offset: request.offset as number,
        limit: request.limit as number,
        ...(typeof request.after === "string" ? { after: request.after } : {}),
        ...(typeof request.sessionId === "string" ? { sessionId: request.sessionId } : {}),
        ...(request.heldAnswers === true ? { heldAnswers: true } : {}),
      })
      .then((page) =>
        transcriptPage(
          request,
          page,
          this.work.senders.readBack,
          this.handlers.annotate,
          this.handlers.crossedRelations,
        ),
      )
      .then(
        (page) => this.write(JSON.stringify(page)),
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
      (started) => this.write(JSON.stringify(startedResponse(started, id))),
      (error: unknown) => this.fail(id, error),
    );
    this.wait(task);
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
      const reads = decoderReads(request);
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
      const decoder = this.handlers.createDecoder(request.provider as string);
      // The session host moved the decoder off a replaced core inside a turn (pli_394cf43f).
      if (request.inTurn === true && resumesTurns(decoder)) decoder.resumeTurn();
      this.decoders.open(decoderId, decoder);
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
   * sends again. Other requests are answered meanwhile. One that `renews` also hears by then
   * whether its session runs on outdated settings (ADR-1065).
   */
  private openedOnce(request: Request, known: Promise<void> | null): void {
    const decoder = this.decoders.get(request.decoderId as string);
    const stops = request.stopInput === true && decoder !== undefined && interruptsTurns(decoder);
    const stopInput = stops ? Buffer.from(decoder.stopInput()).toString("base64") : undefined;
    let settingsOutdated: boolean | undefined;
    const settings = this.settingsRead(request)?.then((outdated) => (settingsOutdated = outdated));
    const answer = () => {
      if (settings !== undefined && settingsOutdated === undefined) this.settingsUnread("late");
      this.decoded(request.id, [], { stopInput, settingsOutdated });
    };
    const awaited = [known, settings].filter((each) => each !== null && each !== undefined);
    if (awaited.length === 0) answer();
    else this.wait(within(Promise.all(awaited), DECODER_ROOM_WAIT_MS).then(answer));
  }

  /** Whether the opening's session runs on outdated settings; null when it does not ask. */
  private settingsRead(request: Request): Promise<boolean> | null {
    const { settingsOutdated } = this.handlers;
    if (request.renews !== true || typeof request.sessionId !== "string") return null;
    if (settingsOutdated === undefined) return null;
    return settingsOutdated(request.provider as string, request.sessionId).catch(
      (error: unknown) => {
        this.settingsUnread((error as NodeJS.ErrnoException).code ?? "unknown");
        return false;
      },
    );
  }

  /** Reports that an opening could not say whether its session runs on outdated settings. */
  private settingsUnread(why: string): void {
    this.handlers.report?.(`session_settings_unread ${why}`);
  }

  /** The owner's answer to a question with choices. */
  private answerQuestion(request: Request, decoder: HostedStreamDecoder): void {
    const answers = request.answers as Record<string, string>;
    const answered = answersQuestions(decoder)
      ? decoder.answer(request.requestId as string, answers)
      : null;
    if (answered === null || answered.input.length === 0) {
      const code = answered === null ? "questions_unsupported" : "question_not_open";
      this.fail(request.id, { code });
      return;
    }
    const session = this.decoders.sessionOf(request.decoderId as string);
    const input = Buffer.from(answered.input).toString("base64");
    this.work.answered(session, request.messageId as string | undefined, answers, () =>
      this.decoded(request.id, answered.events, { input }),
    );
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
      const ids = request as SentIds;
      const shown = this.rooms.sent(decoderId, sessionId, ids.deliveryId, sent.events);
      const input = Buffer.from(sent.input).toString("base64");
      this.work.sent(sessionId, ids, text, () => this.decoded(request.id, shown, { input }));
      return;
    }
    if (request.kind === "decoder.answer") {
      this.answerQuestion(request, decoder);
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
    const decoded = decoder.output(Buffer.from(request.data as string, "base64"));
    const output = this.decoders.readable(decoderId, decoded);
    const background = this.decoders.takeBackground(decoderId);
    const activity = this.decoders.takeActivity(decoderId);
    const session = this.decoders.sessionOf(decoderId);
    const due = this.work.due(session, decoder, output, background);
    const routed = this.rooms.output(decoderId, session, output);
    const replies = answersQuestions(decoder) ? decoder.takeReplies() : new Uint8Array();
    const input = replies.length === 0 ? undefined : Buffer.from(replies).toString("base64");
    const answer = (turns: readonly RoomDelivery[]) =>
      this.decoded(request.id, [...this.work.lines(session), ...routed.events], {
        input,
        deliveries: [...routed.deliveries, ...turns].slice(0, PUSHED_AT_ONCE),
        background,
        activity,
      });
    // A turn's end is answered once the records hold it, or at the bound (pli_809926fe). The work
    // link takes the output's ends before it answers, so a next output past the bound keeps order.
    if (due === null) answer([]);
    else this.work.answerEnd(due, answer);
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
