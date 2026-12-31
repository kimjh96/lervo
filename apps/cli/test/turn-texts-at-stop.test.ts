import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { terminalProviderSessionDigest } from "../src/terminal-event-coordinates.js";
import { openTerminalTurn, type OpenTerminalTurn } from "../src/terminal-open-turns.js";
import { turnTextsAtStop } from "../src/turn-texts-at-stop.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function directory(): Promise<string> {
  const path = await mkdtemp(resolve(tmpdir(), "lervo-turn-texts-"));
  roots.push(path);
  return path;
}

/** One line of Claude Code's transcript: a text block of the assistant message `id`. */
const said = (id: string, text: string) =>
  `${JSON.stringify({ type: "assistant", message: { id, content: [{ type: "text", text }] } })}\n`;

/** One line of Claude Code's transcript: a tool call of the assistant message `id`. */
const ran = (id: string, command: string) =>
  `${JSON.stringify({
    type: "assistant",
    message: { id, content: [{ type: "tool_use", name: "Bash", input: { command } }] },
  })}\n`;

/** One line of Claude Code's transcript: the prompt `id` that starts a turn. */
const prompted = (id: string) =>
  `${JSON.stringify({
    type: "user",
    uuid: `u-${id}`,
    promptId: id,
    turnPromptId: id,
    message: { content: [{ type: "text", text: "Go on." }] },
  })}\n`;

/** One line of Claude Code's transcript: a tool's result inside the turn of prompt `id`. */
const answered = (id: string) =>
  `${JSON.stringify({
    type: "user",
    uuid: `r-${id}`,
    promptId: id,
    message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "@Mira" }] },
  })}\n`;

/** The marker of a turn that starts `offset` bytes into `path`. */
const startsAt = (path: string, offset: number): NonNullable<OpenTerminalTurn["transcript"]> => ({
  path,
  offset,
  device: "1",
  inode: "1",
  prefixBytes: Math.min(offset, 4096),
  prefixDigest: `sha256:${"0".repeat(64)}`,
});

function marker(extra: Partial<OpenTerminalTurn>): OpenTerminalTurn {
  return {
    provider: "claude",
    providerSessionDigest: terminalProviderSessionDigest("claude", "session"),
    providerTurnDigest: null,
    contextEventId: `evt_${"a".repeat(24)}`,
    openedAt: new Date().toISOString(),
    ...extra,
  };
}

describe("the turn's messages at Stop (pli_b1b8f789)", () => {
  it("reads the text messages after the turn's marker, not the turns before it", async () => {
    const root = await directory();
    const transcript = resolve(root, "session.jsonl");
    const before = said("msg_0", "@Haru from the turn before");
    await writeFile(
      transcript,
      `${before}${said("msg_1", "@Yuna, yours.")}${ran("msg_2", "echo @Haru")}${said("msg_3", "Checking CI.")}`,
    );
    const offset = Buffer.byteLength(before);
    await openTerminalTurn(root, marker({ transcript: startsAt(transcript, offset) }));
    const input = { root, provider: "claude" as const, providerSessionId: "session" };
    expect(await turnTextsAtStop(input)).toEqual(["@Yuna, yours.", "Checking CI."]);
    expect(await turnTextsAtStop({ ...input, transcriptPath: transcript })).toEqual([
      "@Yuna, yours.",
      "Checking CI.",
    ]);
    // Another session has no marker here.
    expect(await turnTextsAtStop({ ...input, providerSessionId: "other" })).toBeNull();
  });

  it("reads whom a message named that the transcript holds only in Claude Code's words", async () => {
    const root = await directory();
    const transcript = resolve(root, "session.jsonl");
    const block = { type: "thinking", thinking: "@Yuna, yours." };
    const retold = {
      type: "assistant",
      thinkingDisplay: "updates",
      message: { id: "msg_1", content: [block] },
    };
    await writeFile(transcript, `${JSON.stringify(retold)}\n${ran("msg_1", "ls")}`);
    await openTerminalTurn(root, marker({ transcript: startsAt(transcript, 0) }));
    expect(
      await turnTextsAtStop({ root, provider: "claude", providerSessionId: "session" }),
    ).toEqual(["@Yuna, yours."]);
  });

  it("reads nothing for Codex, whose adapter reads no turn messages, even with a marker", async () => {
    const root = await directory();
    const transcript = resolve(root, "codex.jsonl");
    await writeFile(transcript, said("msg_1", "@Yuna, yours."));
    await openTerminalTurn(
      root,
      marker({
        provider: "codex",
        providerSessionDigest: terminalProviderSessionDigest("codex", "session"),
        transcript: startsAt(transcript, 0),
      }),
    );
    const input = { root, providerSessionId: "session", transcriptPath: transcript };
    expect(await turnTextsAtStop({ ...input, provider: "codex" })).toBeNull();
  });

  it("reads the transcript the provider gave Stop from the marker's position", async () => {
    const root = await directory();
    const before = said("msg_0", "@Haru from the turn before");
    const stale = resolve(root, "stale.jsonl");
    const given = resolve(root, "given.jsonl");
    await writeFile(stale, `${before}${said("msg_1", "@Mira, stale.")}`);
    await writeFile(given, `${before}${said("msg_1", "@Yuna, yours.")}`);
    await openTerminalTurn(
      root,
      marker({ transcript: startsAt(stale, Buffer.byteLength(before)) }),
    );
    const input = { root, provider: "claude" as const, providerSessionId: "session" };
    expect(await turnTextsAtStop({ ...input, transcriptPath: given })).toEqual(["@Yuna, yours."]);
  });

  it("reads a session's first turn from the start of the transcript it created", async () => {
    const root = await directory();
    const transcript = resolve(root, "first.jsonl");
    await openTerminalTurn(root, marker({ transcriptAbsent: transcript }));
    await writeFile(transcript, said("msg_1", "@Sena, next is yours."));
    const input = { root, provider: "claude" as const, providerSessionId: "session" };
    expect(await turnTextsAtStop({ ...input, transcriptPath: transcript })).toEqual([
      "@Sena, next is yours.",
    ]);
    // A session that continues another begins with a copy of that one's lines (ADR-1168), whose
    // messages are no words of this turn.
    const begun = "2026-12-31T05:18:29.156Z";
    const at = (uuid: string, timestamp: string, line: string) =>
      `${JSON.stringify({ ...(JSON.parse(line) as object), uuid, timestamp })}\n`;
    const copied = [
      `${JSON.stringify({ type: "derived-from", sessions: [{ via: "fork" }] })}\n`,
      `${JSON.stringify({ type: "queue-operation", timestamp: begun })}\n`,
      at("a", "2026-12-31T05:17:39.419Z", said("msg_0", "@Haru from the earlier session")),
      at("b", begun, said("msg_1", "@Sena, next is yours.")),
    ];
    await writeFile(transcript, copied.join(""));
    expect(await turnTextsAtStop({ ...input, transcriptPath: transcript })).toEqual([
      "@Sena, next is yours.",
    ]);
    // Where the copy cannot say what is the session's own, no text is taken for the turn's.
    await writeFile(transcript, copied.toSpliced(1, 1).join(""));
    expect(await turnTextsAtStop({ ...input, transcriptPath: transcript })).toBeNull();
    // Without the path the provider gave Stop, the created transcript is not known to be it.
    expect(await turnTextsAtStop(input)).toBeNull();
    // Another transcript is not the one this turn created, so none of it is this turn's.
    const other = resolve(root, "other.jsonl");
    await writeFile(other, said("msg_0", "@Haru from another session"));
    expect(await turnTextsAtStop({ ...input, transcriptPath: other })).toBeNull();
  });

  it("reads a turn without a marker from the line of its prompt (pli_95cff379)", async () => {
    const root = await directory();
    const transcript = resolve(root, "unmarked.jsonl");
    await writeFile(
      transcript,
      [
        prompted("p0"),
        said("msg_0", "@Haru from the turn before"),
        prompted("p1"),
        said("msg_1", "@Yuna, yours."),
        ran("msg_2", "echo @Haru"),
        answered("p1"),
        said("msg_3", "Checking CI."),
      ].join(""),
    );
    // A prompt answered from the cached base, or degraded, opens no marker.
    const input = { root, provider: "claude" as const, providerSessionId: "session" };
    expect(await turnTextsAtStop({ ...input, transcriptPath: transcript })).toEqual([
      "@Yuna, yours.",
      "Checking CI.",
    ]);
    // Without the path the provider gave Stop, there is no transcript to look for the prompt in.
    expect(await turnTextsAtStop(input)).toBeNull();
    // A transcript with no prompt line has no turn start to read from.
    const promptless = resolve(root, "promptless.jsonl");
    await writeFile(promptless, said("msg_1", "@Yuna, yours."));
    expect(await turnTextsAtStop({ ...input, transcriptPath: promptless })).toBeNull();
    // A marker still wins over the prompt: the turn starts where its marker says.
    await openTerminalTurn(
      root,
      marker({ transcript: startsAt(transcript, prompted("p0").length) }),
    );
    expect(await turnTextsAtStop({ ...input, transcriptPath: transcript })).toEqual([
      "@Haru from the turn before",
      "@Yuna, yours.",
      "Checking CI.",
    ]);
  });
});
