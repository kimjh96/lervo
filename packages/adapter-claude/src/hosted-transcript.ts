import { rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import {
  type HostedDecodedContent,
  type HostedImageMark,
  type HostedImageMediaType,
  type HostedTranscriptItem,
  imageMark,
} from "@lervo/adapter-contract";

import { askedAndAnswered } from "./hosted-questions.js";
import { compacted, peerMessage } from "./hosted-stream-items.js";
import { MAX_LINE_CHARACTERS } from "./hosted-transcript-lines.js";
import type { CheckedLine, LinePlace, TranscriptCallPlace } from "./hosted-transcript-mark.js";
import {
  claudeShellOutput,
  claudeToolAddsLine,
  claudeToolDetail,
  type ClaudeToolCall,
} from "./hosted-tool-detail.js";
import { asRecord } from "./normalization-utils.js";

const MAX_TOOL_NAME_CHARACTERS = 64;
const COMMAND_NAME = /<command-name>\/?([^<]{1,200})<\/command-name>/u;
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/u;
const COMMAND_OUTPUT = /^\s*<local-command-(?:stdout|stderr)>/u;

/**
 * What the person typed, for a line Claude Code records for a slash command: the command and its
 * arguments, as the live conversation shows the message sent. A command's local output is for
 * the terminal and is no message, so it reads as nothing; any other text stays as it is.
 */
export function typedText(value: string): string | undefined {
  if (COMMAND_OUTPUT.test(value)) return undefined;
  const name = COMMAND_NAME.exec(value)?.[1]?.trim();
  if (name === undefined) return value;
  const args = COMMAND_ARGS.exec(value)?.[1]?.trim() ?? "";
  return args.length === 0 ? `/${name}` : `/${name} ${args}`;
}

const MAX_IMAGES = 3;
/** A prompt of Claude Code's image placeholders alone, which images alone carry as their text. */
const PLACEHOLDERS_ONLY = /^\s*(?:\[Image #\d+\]\s*)+$/u;
const IMAGE_MEDIA_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** The mark of an image block the person sent, or undefined for one the reader cannot tell. */
function transcriptImage(block: Line): HostedImageMark | undefined {
  const source = asRecord(block.source);
  const mediaType = text(source?.media_type);
  const data = text(source?.data);
  if (source?.type !== "base64" || data === undefined || mediaType === undefined) return undefined;
  if (!IMAGE_MEDIA_TYPES.includes(mediaType)) return undefined;
  return imageMark({ mediaType: mediaType as HostedImageMediaType, data });
}

type Line = Record<string, unknown>;

/** A call whose result has not been read, with the line that made it when the reader said. */
interface PendingCall extends ClaudeToolCall {
  readonly line: CheckedLine | undefined;
}

/** The tool Claude Code asks the person's choices with. */
const ASK_USER_QUESTION = "AskUserQuestion";

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Where Claude Code keeps a session's transcript: `projects/<directory>/<session>.jsonl` under
 * its configuration directory, where `<directory>` is the working directory with every character
 * other than a letter or a digit replaced by `-`.
 */
export function claudeTranscriptPath(
  session: { readonly sessionId: string; readonly workingDirectory: string },
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const configuration = environment.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const directory = session.workingDirectory.replaceAll(/[^A-Za-z0-9]/gu, "-");
  return join(configuration, "projects", directory, `${session.sessionId}.jsonl`);
}

/**
 * Decodes Claude Code's transcript into the items the native conversation shows, as the stream
 * decoder does for a live session: the person's messages, the agent's text, and one tool-activity
 * item per tool result with the same detail, and the `context_compacted` notice where Claude Code
 * compacted the conversation. Subagent lines, meta lines, thinking, and the compaction's summary
 * for the model are not part of the conversation.
 */
export class ClaudeTranscriptDecoder {
  /** Calls whose result has not been read, by tool use ID. */
  private readonly tools = new Map<string, PendingCall>();
  /**
   * The last message of a model answer that stopped with `end_turn`, marked as the answer's end
   * and held until the next lines say whether the turn ended there. Claude Code then runs its Stop hooks, and a hook may send
   * the agent on, so the message alone does not end the turn.
   */
  private closing: HostedTranscriptItem | undefined;

  constructor(private readonly home: string | undefined = homedir()) {}

  /**
   * The items of one transcript line, oldest first. A message that may have ended its turn is
   * held back until a later line decides: it leaves marked as the turn's end once Claude Code
   * records that its Stop hooks ran and none sent the agent on, and unmarked before anything
   * else the conversation shows. {@link end} releases one still held when the transcript ends.
   * `place` gives where the line lies, with its check, so a call it makes can be found again
   * ({@link pending}); it is asked only for a line that makes a call.
   */
  line(source: string, place?: LinePlace): HostedTranscriptItem[] {
    if (source.length > MAX_LINE_CHARACTERS) return [];
    let line: Line | undefined;
    try {
      line = asRecord(JSON.parse(source));
    } catch {
      return [];
    }
    const held = this.closing;
    if (held !== undefined && line?.isSidechain !== true && line?.subtype === "stop_hook_summary") {
      this.closing = undefined;
      // A hook that sent the agent on leaves its error here, and the turn goes on.
      const stopped = Array.isArray(line.hookErrors) && line.hookErrors.length === 0;
      return [stopped && line.type === "system" ? { ...held, endsTurn: true } : held];
    }
    const items = this.items(line, place);
    if (items.length === 0) return [];
    this.closing = undefined;
    const last = items.at(-1);
    const closes =
      line?.type === "assistant" &&
      asRecord(line.message)?.stop_reason === "end_turn" &&
      last?.content.kind === "agent_message";
    if (closes) this.closing = { ...items.pop()!, endsAnswer: true };
    return held === undefined ? items : [held, ...items];
  }

  /**
   * The calls still waiting for their result, with the lines that made them, when nothing else is
   * held: every item of the lines read so far has left. Null while a message is held, or when a
   * waiting call's line is unknown, so no read can resume here.
   */
  pending(): TranscriptCallPlace[] | null {
    if (this.closing !== undefined) return null;
    const places: TranscriptCallPlace[] = [];
    for (const [id, { line }] of this.tools) {
      if (line === undefined) return null;
      places.push({ id, line });
    }
    return places;
  }

  /**
   * Knows again the calls `ids` that the line `source` at `place` made, as a read that resumes
   * after that line needs them. False when the line makes no such call.
   */
  recall(source: string, ids: readonly string[], place: CheckedLine): boolean {
    let line: Line | undefined;
    try {
      line = asRecord(JSON.parse(source));
    } catch {
      return false;
    }
    const content = asRecord(line?.message)?.content;
    const wanted = new Set(ids);
    for (const block of Array.isArray(content) ? content.map(asRecord) : []) {
      const id = text(block?.id);
      const name = text(block?.name);
      if (block?.type !== "tool_use" || id === undefined || name === undefined) continue;
      if (!wanted.delete(id)) continue;
      this.tools.set(id, { name, input: block.input, line: place });
    }
    return wanted.size === 0;
  }

  /** The item still held when the transcript ends: its turn has not ended, or no hook said so. */
  end(): HostedTranscriptItem[] {
    const held = this.closing;
    this.closing = undefined;
    return held === undefined ? [] : [held];
  }

  private items(line: Line | undefined, place: LinePlace | undefined): HostedTranscriptItem[] {
    // A message another session sent is a meta line with the sender in its origin.
    const peer = line === undefined ? undefined : peerMessage(asRecord(line.origin));
    if (peer !== undefined) {
      const at = Date.parse(text(line?.timestamp) ?? "");
      return Number.isNaN(at) ? [] : [item(peer, at)];
    }
    // The summary Claude Code writes after a compaction is for the model, not the conversation, and
    // so is a turn Claude Code itself sends the agent, such as a background task's notification:
    // its `origin` names what sent it, and only another session's message is a person's to read.
    if (
      line === undefined ||
      line.isSidechain === true ||
      line.isMeta === true ||
      (line.type === "user" && asRecord(line.origin)?.kind !== undefined) ||
      line.isCompactSummary === true ||
      line.isVisibleInTranscriptOnly === true
    )
      return [];
    const createdAtMs = Date.parse(text(line.timestamp) ?? "");
    if (Number.isNaN(createdAtMs)) return [];
    const message = asRecord(line.message);
    const content = message?.content;
    if (line.type === "user")
      return this.user(content, createdAtMs, {
        workingDirectory: text(line.cwd),
        structured: line.toolUseResult,
      });
    if (line.type === "attachment") return this.queued(asRecord(line.attachment), createdAtMs);
    if (line.type === "assistant") return this.assistant(content, createdAtMs, place);
    if (line.type === "system" && line.subtype === "compact_boundary")
      return [item(compacted(asRecord(line.compactMetadata)?.trigger), createdAtMs)];
    return [];
  }

  /**
   * A message the person sent while a turn was running: Claude Code adds it to that turn as a
   * queued command and writes no user line for it, so this is the only record that it was read.
   * A queued command Claude Code itself sends, such as a background task's notification, names
   * what sent it in its `origin`, as a user line does.
   */
  private queued(attachment: Line | undefined, createdAtMs: number): HostedTranscriptItem[] {
    if (attachment?.type !== "queued_command" || attachment.commandMode !== "prompt") return [];
    if (asRecord(attachment.origin)?.kind !== undefined) return [];
    return this.user(attachment.prompt, createdAtMs, {
      workingDirectory: undefined,
      structured: undefined,
    });
  }

  private user(
    content: unknown,
    createdAtMs: number,
    context: { readonly workingDirectory: string | undefined; readonly structured: unknown },
  ): HostedTranscriptItem[] {
    if (typeof content === "string") {
      const typed = typedText(content);
      return typed === undefined || typed.trim().length === 0
        ? []
        : [item({ kind: "user_message", text: typed }, createdAtMs)];
    }
    if (!Array.isArray(content)) return [];
    const items: HostedTranscriptItem[] = [];
    const words: string[] = [];
    const marks: HostedImageMark[] = [];
    const blocks = content.map(asRecord).filter((block): block is Line => block !== undefined);
    const results = blocks.filter((block) => block.type === "tool_result").length;
    for (const block of blocks) {
      const value = text(block.text);
      const typed = value === undefined ? undefined : typedText(value);
      if (block.type === "text" && typed !== undefined) words.push(typed);
      if (block.type === "image" && marks.length < MAX_IMAGES) {
        const mark = transcriptImage(block);
        if (mark !== undefined) marks.push(mark);
      }
      if (block.type !== "tool_result") continue;
      const id = text(block.tool_use_id);
      const call = id === undefined ? undefined : this.tools.get(id);
      if (id === undefined || call === undefined) continue;
      this.tools.delete(id);
      if (!claudeToolAddsLine(call.name)) continue;
      if (call.name === ASK_USER_QUESTION) {
        // The person's choices read as their message; a reply in their own words is its own line.
        const { said } = askedAndAnswered(call.input, results === 1 ? context.structured : null);
        if (said !== null) items.push(item({ kind: "user_message", text: said }, createdAtMs));
        continue;
      }
      const failed = block.is_error === true;
      // The structured result belongs to the line's only result.
      const result = {
        content: block.content,
        failed,
        structured: results === 1 ? context.structured : undefined,
      };
      const detail = claudeToolDetail(call, result, {
        workingDirectory: context.workingDirectory,
        home: this.home,
      });
      const output = claudeShellOutput(detail, result);
      items.push(
        item(
          {
            kind: "tool_activity",
            name: call.name.slice(0, MAX_TOOL_NAME_CHARACTERS),
            status: failed ? "failed" : "succeeded",
            calls: 1,
            ...(detail === undefined ? {} : { detail }),
            ...(output === undefined ? {} : { output }),
          },
          createdAtMs,
        ),
      );
    }
    const joined = words.join("\n\n");
    // Images sent alone read as images alone, as the live conversation shows them.
    const said = marks.length > 0 && PLACEHOLDERS_ONLY.test(joined) ? "" : joined;
    if (said.trim().length > 0 || marks.length > 0)
      items.unshift(
        item(
          { kind: "user_message", text: said, ...(marks.length === 0 ? {} : { images: marks }) },
          createdAtMs,
        ),
      );
    return items;
  }

  private assistant(
    content: unknown,
    createdAtMs: number,
    place: LinePlace | undefined,
  ): HostedTranscriptItem[] {
    if (!Array.isArray(content)) return [];
    const items: HostedTranscriptItem[] = [];
    for (const block of content.map(asRecord)) {
      if (block === undefined) continue;
      if (block.type === "tool_use") {
        const id = text(block.id);
        const name = text(block.name);
        if (id !== undefined && name !== undefined)
          this.tools.set(id, { name, input: block.input, line: place?.() });
        // A question the agent asked with choices reads as its question, as it did live.
        const { asked } =
          name === ASK_USER_QUESTION ? askedAndAnswered(block.input, null) : { asked: null };
        if (asked !== null) items.push(item({ kind: "question", text: asked }, createdAtMs));
      }
      const value = text(block.text);
      if (block.type === "text" && value !== undefined && value.trim().length > 0)
        items.push(item({ kind: "agent_message", text: value }, createdAtMs));
    }
    return items;
  }
}

function item(content: HostedDecodedContent, createdAtMs: number): HostedTranscriptItem {
  return { content, createdAtMs };
}

/**
 * The size of Claude Code's transcript of the session in `workingDirectory`, or null when it keeps
 * none. Claude Code writes one once the session's first message arrives, and `--resume` of a
 * session without one ends at once with "No conversation found". A failure other than a missing
 * file is thrown, so an unreadable transcript is never taken for an absent one.
 */
export async function claudeTranscriptBytes(
  session: { readonly sessionId: string; readonly workingDirectory: string },
  environment: NodeJS.ProcessEnv = process.env,
): Promise<number | null> {
  try {
    return (await stat(claudeTranscriptPath(session, environment))).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Removes Claude Code's record of the session: its transcript and the directory beside it named
 * by the session ID, which holds its subagents' transcripts and the tool results it kept apart.
 * Claude Code's own cleanup removes only the transcript, so a directory left behind would stay.
 * Either already gone is no failure. The transcript goes last, so a removal that stops part way
 * leaves the record to be found and removed again.
 */
export async function removeClaudeTranscript(
  session: { readonly sessionId: string; readonly workingDirectory: string },
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const { sessionId } = session;
  // The directory is removed whole, so it must be the session's own and never a parent of it.
  if (
    sessionId === "" ||
    sessionId === "." ||
    sessionId === ".." ||
    basename(sessionId) !== sessionId
  )
    throw new Error(`Lervo could not remove the session record of ${JSON.stringify(sessionId)}.`);
  const transcript = claudeTranscriptPath(session, environment);
  await rm(join(dirname(transcript), sessionId), { recursive: true, force: true });
  await rm(transcript, { force: true });
}
