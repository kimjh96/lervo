import {
  type HostedActivityReporting,
  type HostedBackgroundReporting,
  type HostedBackgroundTask,
  type HostedDecodedContent,
  type HostedDecodedEvent,
  type HostedImageSending,
  type HostedSentImage,
  type HostedStreamDecoder,
  type HostedTurnInterrupting,
  type HostedTurnResuming,
  type HostedTurnActivity,
  type HostedTurnEnd,
  type HostedTurnEndReporting,
  type HostedAnswerEndReporting,
  type HostedRetoldReporting,
  type HostedTurnUsage,
  type HostedUsageReporting,
  imageMark,
  type HostedQuestionAnswering,
  type HostedUptakeReporting,
} from "@lervo/adapter-contract";
import type { ResourceAccountingDescriptor } from "@lervo/schemas";
import { homedir } from "node:os";

import {
  claudeShellOutput,
  claudeToolAddsLine,
  claudeToolDetail,
  type ClaudeToolCall,
} from "./hosted-tool-detail.js";
import { ClaudeSessionSignals } from "./hosted-session-signals.js";
import { ClaudeQuestions } from "./hosted-questions.js";
import { compacted, imagePlaceholders, peerMessage, spokenUpdate } from "./hosted-stream-items.js";
import { blocks, text, type Line } from "./hosted-stream-lines.js";
import { ClaudeTurnRest } from "./hosted-turn-rest.js";
import { CLAUDE_HOSTED_USAGE_ACCOUNTING, turnUsage } from "./hosted-usage.js";
import { asRecord } from "./normalization-utils.js";

/** A line longer than this is dropped up to its end, so one bad line cannot grow memory. */
const MAX_LINE_CHARACTERS = 16 * 1024 * 1024;
const MAX_TOOL_NAME_CHARACTERS = 64;
const MAX_PARAMETER_CHARACTERS = 256;
/** The `terminal_reason` of a turn a hook ended with `continue: false`. */
const HOOK_STOPPED = "hook_stopped";
/** The status that returns a turn to work after the person answered its question. */
const RESUMED: HostedDecodedEvent = { kind: "status", event: "turn_started" };

/** A stream-json control request that interrupts the running turn. */
function interruptLine(requestId: string): Uint8Array {
  const line = JSON.stringify({
    type: "control_request",
    request_id: requestId,
    request: { subtype: "interrupt" },
  });
  return new TextEncoder().encode(`${line}\n`);
}

/**
 * Decodes Claude Code's `stream-json` output with partial messages into conversation events.
 *
 * - Text blocks stream: `content_block_start` starts an agent message, `text_delta` extends it,
 *   and `content_block_stop` completes it.
 * - What the agent says before a tool call arrives as a `thinking` block ({@link spokenUpdate})
 *   and becomes a whole agent message from the full assistant line.
 * - A tool call becomes one tool-activity item when its result arrives, succeeded or failed, with
 *   a bounded detail of what it acted on and showed. Paths show relative to the session's working
 *   directory, which the `system` `init` line names.
 * - `result` ends the turn, once Claude Code says whether another follows (`ClaudeTurnRest`). A
 *   turn the user stopped adds the `turn_stopped` notice, and any other turn that did not succeed
 *   adds the `provider_turn_failed` notice.
 *   Its per-model usage since the previous result is kept for `takeUsage`, never shown.
 * - Replayed user messages (`--replay-user-messages`) repeat the person's own, which `send`
 *   already showed; one another session sent becomes that session's message.
 * - The feedback of a Stop hook that held the turn adds `answer_held` after the answer.
 * - A `compact_boundary` line, where Claude Code compacted the conversation, adds the
 *   `context_compacted` notice. Background work (`takeBackground`), what the turn does between
 *   items (`takeActivity`), the messages that ended an answer (`takeAnswerEnds`), the messages
 *   Claude Code worded itself (`takeRetold`), and when it took up work (`takeUptakes`) are reported outside the conversation. Subagent messages, the
 *   model's own thinking, hooks, and other system lines are not part of the conversation.
 */

export class ClaudeHostedStreamDecoder
  implements
    HostedStreamDecoder,
    HostedUsageReporting,
    HostedTurnInterrupting,
    HostedTurnResuming,
    HostedImageSending,
    HostedQuestionAnswering,
    HostedBackgroundReporting,
    HostedActivityReporting,
    HostedTurnEndReporting,
    HostedAnswerEndReporting,
    HostedRetoldReporting,
    HostedUptakeReporting
{
  private readonly decoder = new TextDecoder();
  private partial = "";
  private dropping = false;
  private inTurn = false;
  private readonly rest = new ClaudeTurnRest();
  /** Ends the turn whose `result` came, once Claude Code says what follows it. */
  private ending: (() => HostedDecodedEvent[]) | null = null;
  /** The index of the text block that is streaming, if any. */
  private streamingBlock: number | null = null;
  /** Whether the current assistant message streamed its text, so the full copy is a repeat. */
  private streamedText = false;
  /** Calls whose result has not arrived, by tool use ID. */
  private readonly tools = new Map<string, ClaudeToolCall>();
  /** The session's working directory, from the `system` `init` line. */
  private workingDirectory: string | undefined;
  /** Whether the user asked to stop the running turn, so its end says it was stopped. */
  private interrupting = false;
  private interruptions = 0;
  /** Finished turns' usage that the caller has not taken yet. */
  private usage: HostedTurnUsage[] = [];
  /** The model of the turn's last assistant message, for a result without per-model usage. */
  private lastModel: string | undefined;
  /** The questions Claude Code asks with choices, and its other control requests. */
  private readonly questions = new ClaudeQuestions();
  private readonly signals: ClaudeSessionSignals;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly home: string | undefined = homedir(),
  ) {
    this.signals = new ClaudeSessionSignals(now);
  }

  send(value: string): { input: Uint8Array; events: HostedDecodedEvent[] } {
    return this.sendWithImages(value, []);
  }

  /**
   * The message as one stream-json user line: the text, then each image as Base64. Images alone
   * carry Claude Code's own placeholders, "[Image #1]", as their text, as its terminal does, so
   * prompt hooks and Lervo's retrieval read a prompt. The conversation still shows the images
   * alone.
   */
  sendWithImages(
    value: string,
    images: readonly HostedSentImage[],
  ): { input: Uint8Array; events: HostedDecodedEvent[] } {
    const said = value.length > 0 ? value : imagePlaceholders(images.length);
    const content = [
      ...(said.length === 0 ? [] : [{ type: "text", text: said }]),
      ...images.map((image) => ({
        type: "image",
        source: { type: "base64", media_type: image.mediaType, data: image.data },
      })),
    ];
    const line = JSON.stringify({ type: "user", message: { role: "user", content } });
    // A message written while a question waits answers it in prose, and the turn goes on.
    const resumes = this.inTurn && this.questions.waiting();
    this.rest.given(!this.inTurn);
    this.questions.settleOpen();
    const settled = this.questions.takeReplies();
    const marks = images.map(imageMark);
    const events: HostedDecodedEvent[] = [
      {
        kind: "item",
        content: {
          kind: "user_message",
          text: value,
          ...(marks.length === 0 ? {} : { images: marks }),
        },
        createdAtMs: this.now(),
      },
    ];
    events.push(...(resumes ? [RESUMED] : this.startTurn()));
    return { input: new TextEncoder().encode(`${settled}${line}\n`), events };
  }

  output(chunk: Uint8Array): HostedDecodedEvent[] {
    const events: HostedDecodedEvent[] = [];
    let rest = this.decoder.decode(chunk, { stream: true });
    while (rest.length > 0) {
      const end = rest.indexOf("\n");
      const piece = end === -1 ? rest : rest.slice(0, end);
      rest = end === -1 ? "" : rest.slice(end + 1);
      if (!this.dropping) this.partial += piece;
      if (this.partial.length > MAX_LINE_CHARACTERS) {
        this.partial = "";
        this.dropping = true;
      }
      if (end === -1) break;
      const complete = this.partial;
      this.partial = "";
      if (this.dropping) {
        this.dropping = false;
        continue;
      }
      events.push(...this.line(complete));
    }
    return events;
  }

  private line(source: string): HostedDecodedEvent[] {
    let line: Line | undefined;
    try {
      line = asRecord(JSON.parse(source));
    } catch {
      return [];
    }
    if (line === undefined) return [];
    if (line.parent_tool_use_id !== null && line.parent_tool_use_id !== undefined) return [];
    const before = this.follows(line);
    // A result is of its turn's end, which may wait.
    if (line.type !== "result") this.signals.observe(line);
    return [...before, ...this.decoded(line)];
  }

  /** What a line says of the turn before it, whose end may have waited for it. */
  private follows(line: Line): HostedDecodedEvent[] {
    const said = this.rest.observe(line);
    if (said === null) return [];
    const ended = this.ending?.() ?? [];
    if (said === "works") return [...ended, ...this.startTurn()];
    // Nothing follows, so a stop asked for while an end waited stopped nothing. A turn that Claude
    // Code took up and that wrote nothing has no result of its own.
    const stopped = this.stopping();
    return this.inTurn ? [...ended, ...this.over(null, stopped, false)] : ended;
  }

  private decoded(line: Line): HostedDecodedEvent[] {
    switch (line.type) {
      case "stream_event":
        return this.streamEvent(asRecord(line.event));
      case "assistant":
        this.lastModel = text(asRecord(line.message)?.model) ?? this.lastModel;
        return this.assistant(line);
      case "user":
        // With replayed user messages, the person's own messages repeat what `send` showed; a
        // message another session sent shows as that session's message.
        if (line.isReplay === true) {
          const message = peerMessage(asRecord(line.origin));
          return message === undefined ? [] : [this.item(message)];
        }
        if (this.signals.answerEnds.holds(line))
          return [{ kind: "answer_held", createdAtMs: this.now() }];
        return this.toolResults(line);
      case "result":
        return this.result(line);
      case "control_request": {
        const asked = this.questions.request(line);
        return asked === null
          ? []
          : [this.item(asked), { kind: "status", event: "question_asked" }];
      }
      case "system":
        if (line.subtype === "init") {
          this.workingDirectory = text(line.cwd) ?? this.workingDirectory;
          return this.startTurn();
        }
        if (line.subtype === "compact_boundary")
          return [this.item(compacted(asRecord(line.compact_metadata)?.trigger))];
        return [];
      default:
        return [];
    }
  }

  private startTurn(): HostedDecodedEvent[] {
    if (this.inTurn) return [];
    this.inTurn = true;
    return [{ kind: "status", event: "turn_started" }];
  }

  private streamEvent(event: Line | undefined): HostedDecodedEvent[] {
    if (event === undefined) return [];
    const index = typeof event.index === "number" ? event.index : null;
    switch (event.type) {
      case "message_start":
        this.streamedText = false;
        return this.startTurn();
      case "content_block_start": {
        const block = asRecord(event.content_block);
        if (block?.type === "tool_use") {
          const id = text(block.id);
          const name = text(block.name);
          // The input streams in; the full assistant message that follows carries it whole.
          if (id !== undefined && name !== undefined && !this.tools.has(id))
            this.tools.set(id, { name, input: {} });
          return [];
        }
        if (block?.type !== "text" || index === null) return [];
        this.streamingBlock = index;
        this.streamedText = true;
        return [this.started({ kind: "agent_message", text: text(block.text) ?? "" })];
      }
      case "content_block_delta": {
        const delta = asRecord(event.delta);
        const value = text(delta?.text);
        if (delta?.type !== "text_delta" || index !== this.streamingBlock || !value) return [];
        return [{ kind: "delta", text: value }];
      }
      case "content_block_stop":
        if (index === null || index !== this.streamingBlock) return [];
        this.streamingBlock = null;
        return [{ kind: "finish" }];
      default:
        return [];
    }
  }

  /**
   * The full assistant message. Its text repeats what streamed, unless nothing streamed; what the
   * agent said before a tool call never streams, so it shows from here.
   */
  private assistant(line: Line): HostedDecodedEvent[] {
    const events: HostedDecodedEvent[] = [];
    for (const block of blocks(line)) {
      if (block.type === "tool_use") {
        const id = text(block.id);
        const name = text(block.name);
        if (id !== undefined && name !== undefined)
          this.tools.set(id, { name, input: block.input });
      }
      const spoken = spokenUpdate(block, line.thinking_display);
      if (spoken !== undefined) events.push(this.item(spoken));
      const value = text(block.text);
      if (block.type === "text" && !this.streamedText && value)
        events.push(this.item({ kind: "agent_message", text: value }));
    }
    return events;
  }

  private toolResults(line: Line): HostedDecodedEvent[] {
    const events: HostedDecodedEvent[] = [];
    const results = blocks(line).filter((block) => block.type === "tool_result");
    for (const block of results) {
      const id = text(block.tool_use_id);
      const call = id === undefined ? undefined : this.tools.get(id);
      if (id === undefined || call === undefined) continue;
      this.tools.delete(id);
      // The question and the person's answer already show what the call did.
      if (this.questions.showed(id) || !claudeToolAddsLine(call.name)) continue;
      const failed = block.is_error === true;
      // The structured result belongs to the line's only result.
      const result = {
        content: block.content,
        failed,
        structured: results.length === 1 ? line.tool_use_result : undefined,
      };
      const detail = claudeToolDetail(call, result, {
        workingDirectory: this.workingDirectory,
        home: this.home,
      });
      const output = claudeShellOutput(detail, result);
      events.push(
        this.item({
          kind: "tool_activity",
          name: call.name.slice(0, MAX_TOOL_NAME_CHARACTERS),
          status: failed ? "failed" : "succeeded",
          calls: 1,
          ...(detail === undefined ? {} : { detail }),
          ...(output === undefined ? {} : { output }),
          toolUseId: id,
        }),
      );
    }
    return events;
  }

  private result(line: Line): HostedDecodedEvent[] {
    const events: HostedDecodedEvent[] = [];
    if (this.streamingBlock !== null) {
      this.streamingBlock = null;
      events.push({ kind: "finish" });
    }
    // A stopped turn ends as `aborted_streaming` or `aborted_tools`, the former as an error. A
    // Claude Code without `terminal_reason` is taken at the request, so a turn that finished
    // just before it arrived may show as stopped.
    const reason = text(line.terminal_reason);
    const interrupted = this.stopping();
    const stopped = reason === undefined ? interrupted : reason.startsWith("aborted_");
    const failed = line.subtype !== "success" || line.is_error === true;
    if (stopped)
      events.push(this.item({ kind: "lervo_notice", code: "turn_stopped", parameters: {} }));
    else if (failed)
      events.push(
        this.item({
          kind: "lervo_notice",
          code: "provider_turn_failed",
          parameters: {
            subtype: (text(line.subtype) ?? "unknown").slice(0, MAX_PARAMETER_CHARACTERS),
          },
        }),
      );
    this.tools.clear();
    this.questions.forget();
    const end = () => this.over(line, stopped, failed);
    if (this.rest.ended()) this.ending = end;
    else events.push(...end());
    return events;
  }

  /** Whether the user asked to stop the turn that ends now; the next one was not asked to. */
  private stopping(): boolean {
    const { interrupting } = this;
    this.interrupting = false;
    return interrupting;
  }

  /** The turn is over, with its `result`, or null when it had none. */
  private over(line: Line | null, stopped: boolean, failed: boolean): HostedDecodedEvent[] {
    this.ending = null;
    if (line !== null) this.signals.observe(line);
    this.signals.turnEnds.ended(stopped, failed, line?.terminal_reason === HOOK_STOPPED);
    if (line !== null) this.usage.push(...turnUsage(line, this.lastModel));
    this.inTurn = false;
    return [{ kind: "status", event: "turn_finished" }];
  }

  /** The person's answers to a question with choices, which show as their message. */
  answer(
    requestId: string,
    answers: Readonly<Record<string, string>>,
  ): { input: Uint8Array; events: HostedDecodedEvent[] } {
    const answered = this.questions.answer(requestId, answers);
    if (answered === null) return { input: new Uint8Array(), events: [] };
    // The turn the question paused goes on.
    return {
      input: new TextEncoder().encode(`${answered.line}\n`),
      events: [this.item({ kind: "user_message", text: answered.said }), RESUMED],
    };
  }

  /** The automatic answers to Claude Code's control requests, waiting to be written. */
  takeReplies(): Uint8Array {
    return new TextEncoder().encode(this.questions.takeReplies());
  }

  /**
   * Asks Claude Code to stop the running turn with a stream-json control request. Claude answers
   * with a `control_response` and ends the turn with its `result`, keeping the session, so the
   * next message continues it. With no turn running, nothing is sent.
   */
  interrupt(): { input: Uint8Array; events: HostedDecodedEvent[] } {
    if (!this.inTurn) return { input: new Uint8Array(), events: [] };
    this.interrupting = true;
    this.interruptions += 1;
    return { input: interruptLine(`lervo_interrupt_${this.interruptions}`), events: [] };
  }

  /** Claude Code answers an interrupt with no turn running and goes on waiting. */
  stopInput(): Uint8Array {
    return interruptLine("lervo_stop");
  }

  /**
   * The session host moved this session's decoder inside a turn, at a line boundary outside a
   * streaming text block. The full assistant message that may follow repeats text that streamed
   * before the move; the next `message_start` reads a new message's text again.
   */
  resumeTurn(): void {
    this.inTurn = true;
    this.rest.resumed();
    this.streamedText = true;
  }

  usageAccounting(): ResourceAccountingDescriptor {
    return CLAUDE_HOSTED_USAGE_ACCOUNTING;
  }

  takeBackground(): readonly HostedBackgroundTask[] | null {
    return this.signals.background.take();
  }

  takeActivity(): HostedTurnActivity | null {
    return this.signals.activity.take();
  }

  takeTurnEnds(): readonly HostedTurnEnd[] {
    return this.signals.turnEnds.take();
  }

  takeAnswerEnds(): readonly string[] {
    return this.signals.answerEnds.take();
  }

  takeRetold(): readonly string[] {
    return this.signals.retold.take();
  }

  takeUptakes(): readonly number[] {
    return this.signals.uptakes.take();
  }

  takeUsage(): HostedTurnUsage[] {
    const taken = this.usage;
    this.usage = [];
    return taken;
  }

  private item(content: HostedDecodedContent): HostedDecodedEvent {
    return { kind: "item", content, createdAtMs: this.now() };
  }

  private started(content: HostedDecodedContent): HostedDecodedEvent {
    return { kind: "start", content, createdAtMs: this.now() };
  }
}
