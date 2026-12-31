import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { claudeTranscriptPath, readClaudeTranscript } from "../src/index.js";
import { claudeKnowledge } from "../src/knowledge-reading.js";
import { claudeContextCarriable } from "../src/hosted-session-continuation.js";

const session = {
  sessionId: "5d1f0c2a-7e43-4b8e-9a51-2f6d8c0b7e19",
  workingDirectory: "/Users/me/lervo-wt/continued",
};
const EARLIER = "2026-12-31T05:17:39.419Z";
const BEGUN = "2026-12-31T05:18:29.156Z";
const FIRST = "2026-12-31T05:18:29.171Z";

const fork = { type: "derived-from", sessions: [{ id: "earlier", via: "fork" }] };
const queued = { type: "queue-operation", operation: "enqueue", timestamp: BEGUN };
const boundary = { type: "system", subtype: "compact_boundary", uuid: "a1", timestamp: EARLIER };
const user = (uuid: string, timestamp: string, content: string) => ({
  type: "user",
  uuid,
  timestamp,
  message: { role: "user", content },
});
const said = (uuid: string, timestamp: string, text: string) => ({
  type: "assistant",
  uuid,
  timestamp,
  message: { id: uuid, role: "assistant", content: [{ type: "text", text }] },
});
/** What Claude Code 2.1.358 wrote at the first input of a session forked from another. */
const copied = [
  boundary,
  user("a2", EARLIER, "Earlier words"),
  said("a3", EARLIER, "Earlier answer"),
];
const own = [user("b1", FIRST, "First own words"), said("b2", FIRST, "First own answer")];

const text = (lines: readonly object[]) =>
  lines.map((line) => `${JSON.stringify(line)}\n`).join("");

describe("a session that starts with the context of another (ADR-1168)", () => {
  let environment: NodeJS.ProcessEnv;
  let path: string;

  beforeEach(async () => {
    environment = { CLAUDE_CONFIG_DIR: await mkdtemp(join(tmpdir(), "lervo-claude-continued-")) };
    path = claudeTranscriptPath(session, environment);
    await mkdir(dirname(path), { recursive: true });
  });
  afterEach(() => rm(environment.CLAUDE_CONFIG_DIR!, { recursive: true, force: true }));

  const ownStart = async (lines: readonly object[]) => {
    await writeFile(path, text(lines));
    return claudeKnowledge.ownLinesStart!(path);
  };
  const shown = async (sinceMs?: number) => {
    const items: HostedTranscriptItem[] = [];
    for await (const item of readClaudeTranscript(
      sinceMs === undefined ? session : { ...session, sinceMs },
      environment,
    ))
      items.push(item);
    return items.flatMap(({ content }) => ("text" in content ? [content.text] : []));
  };

  it("has its own lines after the ones copied into it", async () => {
    const before = [{ type: "mode" }, fork, queued, ...copied];
    expect(await ownStart([...before, ...own])).toBe(Buffer.byteLength(text(before)));
    // Nothing of its own is written yet.
    expect(await ownStart(before)).toBe(Buffer.byteLength(text(before)));
  });

  it("counts what the hooks said at its own start, not at a start it copied, as its own", async () => {
    const answer = (uuid: string, timestamp: string) => ({
      type: "attachment",
      uuid,
      timestamp,
      attachment: { type: "hook_additional_context", hookEvent: "SessionStart" },
    });
    const before = [fork, queued, answer("a0", EARLIER), ...copied];
    const started = [answer("b0", "2026-12-31T05:18:29.150Z"), answer("b0b", BEGUN)];
    expect(await ownStart([...before, ...started, ...own])).toBe(Buffer.byteLength(text(before)));
    expect(await ownStart([...before, started[0]!])).toBe(Buffer.byteLength(text(before)));
  });

  it("starts at the first line where nothing was copied, and rejects a transcript it cannot open", async () => {
    const compacted = { type: "derived-from", sessions: [{ id: "earlier", via: "compact" }] };
    expect(await ownStart([compacted, queued, ...own])).toBe(0);
    expect(await ownStart([])).toBe(0);
    await expect(
      claudeKnowledge.ownLinesStart!(join(dirname(path), "none.jsonl")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("says that it does not know when a copy does not name its first input", async () => {
    // Claude Code's terminal interface queues no input.
    expect(await ownStart([fork, ...copied, ...own])).toBeNull();
  });

  it("shows the conversation its own items only, in a whole read and in one from a time", async () => {
    await writeFile(path, text([fork, queued, ...copied, ...own]));
    expect(await shown()).toEqual(["First own words", "First own answer"]);
    expect(await shown(Date.parse(EARLIER))).toEqual(["First own words", "First own answer"]);
    // A copy that does not say where it ends is shown whole: twice is better than not at all.
    await writeFile(path, text([fork, ...copied, ...own]));
    expect(await shown()).toHaveLength(4);
  });

  it("can be taken along only from a compaction near the end of the record", async () => {
    const words = user("c1", EARLIER, `He wrote "subtype":"compact_boundary" ${"가".repeat(400)}`);
    await writeFile(path, text([words, words]));
    // Words that quote the mark are no compaction.
    expect(await claudeContextCarriable(session, environment)).toBe(false);
    await writeFile(path, text([words, boundary, words, words]));
    expect(await claudeContextCarriable(session, environment)).toBe(true);
    expect(await claudeContextCarriable(session, environment, 512)).toBe(false);
  });

  it("finds a compaction that lies across two reads of the record", async () => {
    const mark = '"subtype":"compact_boundary"';
    for (const after of [1, mark.length - 1, mark.length]) {
      // `after` bytes of the mark lie in the last MiB, the rest before it.
      const tail = "x".repeat(1024 * 1024 - after);
      await writeFile(path, `{${mark}${tail}`);
      expect(await claudeContextCarriable(session, environment), String(after)).toBe(true);
    }
  });

  it("fails for a record that is gone, so it is not taken for one without a compaction", async () => {
    await expect(claudeContextCarriable(session, environment)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
