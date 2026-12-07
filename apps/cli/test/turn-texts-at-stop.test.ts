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
    // Without the path the provider gave Stop, the created transcript is not known to be it.
    expect(await turnTextsAtStop(input)).toBeNull();
    // Another transcript is not the one this turn created, so none of it is this turn's.
    const other = resolve(root, "other.jsonl");
    await writeFile(other, said("msg_0", "@Haru from another session"));
    expect(await turnTextsAtStop({ ...input, transcriptPath: other })).toBeNull();
  });
});
