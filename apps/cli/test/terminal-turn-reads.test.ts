// ADR-0852, section 5: the files a closing turn read through the provider's own file tools.
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { TranscriptPosition } from "@lervo/repository-knowledge-runtime";

import { turnFileSteps, turnLoaded } from "../src/terminal-turn-reads.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

/** One line of Claude Code's transcript: a tool call of the assistant message `id`. */
const called = (id: string, name: string, input: Record<string, unknown>) =>
  `${JSON.stringify({
    type: "assistant",
    message: { id, content: [{ type: "tool_use", name, input }] },
  })}\n`;

const position = (path: string, offset: number): TranscriptPosition => ({
  path,
  offset,
  device: "1",
  inode: "1",
  prefixBytes: Math.min(offset, 4096),
  prefixDigest: `sha256:${"0".repeat(64)}`,
});

async function transcript(before: string, turn: string) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-reads-"));
  roots.push(root);
  const path = resolve(root, "session.jsonl");
  await writeFile(path, `${before}${turn}`);
  const end = (await stat(path)).size;
  return {
    root,
    start: position(path, Buffer.byteLength(before)),
    end: position(path, end),
  };
}

const selected = [
  { path: "docs/release.md", documentId: "doc_release" },
  { path: "docs/storage.md", documentId: "doc_storage" },
  { path: "docs/unread.md", documentId: "doc_unread" },
];

describe("the turn's file steps at Stop", () => {
  it("reads file tool reads and writes in order, and never a shell command's reads", async () => {
    const checkout = "/work/repo";
    const { start, end } = await transcript(
      called("msg_0", "Read", { file_path: "/work/repo/docs/earlier.md" }),
      [
        called("msg_1", "Read", { file_path: "/work/repo/docs/release.md" }),
        called("msg_2", "Bash", { command: "cat docs/storage.md" }),
        called("msg_3", "Edit", {
          file_path: "/work/repo/docs/storage.md",
          old_string: "a",
          new_string: "b",
        }),
        called("msg_4", "Read", { file_path: "/work/repo/docs/storage.md" }),
      ].join(""),
    );
    const steps = await turnFileSteps({
      provider: "claude",
      start,
      end,
      workingDirectory: checkout,
    });
    expect(steps).toEqual({
      status: "observed",
      steps: [
        { kind: "read", paths: ["/work/repo/docs/release.md"] },
        { kind: "unobserved" },
        { kind: "write", paths: ["/work/repo/docs/storage.md"] },
        { kind: "read", paths: ["/work/repo/docs/storage.md"] },
      ],
    });
    expect(turnLoaded(steps, selected, checkout)).toEqual({
      origin: "agent_read",
      status: "observed",
      documentIds: ["doc_release", "doc_storage"],
      readCount: 2,
    });
  });

  it("never counts a search that shows names, a count, or matching lines as loaded (ADR-0852, section 5)", async () => {
    // Orin's cases from the review of #1903 at c2d83e99e, and a search that shows matching lines.
    const checkout = "/work/repo";
    const unread = "/work/repo/docs/unread.md";
    const { start, end } = await transcript(
      "",
      [
        called("msg_1", "Grep", {
          pattern: "never-present",
          path: unread,
          output_mode: "files_with_matches",
        }),
        called("msg_2", "Grep", { pattern: "x", path: unread, output_mode: "count" }),
        called("msg_3", "Glob", { pattern: "*.md", path: unread }),
        called("msg_4", "Grep", { pattern: "x", path: unread, output_mode: "content" }),
      ].join(""),
    );
    const steps = await turnFileSteps({
      provider: "claude",
      start,
      end,
      workingDirectory: checkout,
    });
    expect(steps).toEqual({ status: "observed", steps: [] });
    expect(turnLoaded(steps, selected, checkout)).toEqual({
      origin: "agent_read",
      status: "observed",
      documentIds: [],
      readCount: 0,
    });
  });

  it("observes a turn that read nothing as zero reads, not as unknown", async () => {
    const { start, end } = await transcript("", called("msg_1", "Bash", { command: "ls" }));
    const steps = await turnFileSteps({ provider: "claude", start, end, workingDirectory: "/w" });
    expect(turnLoaded(steps, selected, "/w")).toEqual({
      origin: "agent_read",
      status: "observed",
      documentIds: [],
      readCount: 0,
    });
  });

  it("names why the reads are unknown instead of reporting none", async () => {
    const { root, start, end } = await transcript("", called("msg_1", "Read", { file_path: "/a" }));
    const steps = (input: Partial<Parameters<typeof turnFileSteps>[0]>) =>
      turnFileSteps({ provider: "claude", start, end, workingDirectory: root, ...input });
    expect(await steps({ start: null })).toEqual({
      status: "unknown",
      reason: "turn_start_unknown",
    });
    expect(await steps({ end: null })).toEqual({
      status: "unknown",
      reason: "turn_start_unknown",
    });
    expect(await steps({ start: position(resolve(root, "missing.jsonl"), 0) })).toEqual({
      status: "unknown",
      reason: "turn_start_unknown",
    });
    const gone = position(resolve(root, "gone.jsonl"), 0);
    expect(await steps({ start: gone, end: { ...gone, offset: 10 } })).toEqual({
      status: "unknown",
      reason: "transcript_unreadable",
    });
    expect(
      turnLoaded({ status: "unknown", reason: "transcript_truncated" }, selected, root),
    ).toEqual({ origin: "agent_read", status: "unknown", reason: "transcript_truncated" });
  });

  it("reads every call of a turn longer than one chunk, from its first line", async () => {
    const filler = called("msg_f", "Bash", { command: `echo ${"x".repeat(2 * 1024 * 1024)}` });
    const { start, end } = await transcript(
      called("msg_0", "Read", { file_path: "/w/docs/earlier.md" }),
      [
        called("msg_1", "Read", { file_path: "/w/docs/release.md" }),
        filler,
        called("msg_2", "Write", { file_path: "/w/docs/storage.md", content: "b" }),
      ].join(""),
    );
    expect(await turnFileSteps({ provider: "claude", start, end, workingDirectory: "/w" })).toEqual(
      {
        status: "observed",
        steps: [
          { kind: "read", paths: ["/w/docs/release.md"] },
          { kind: "unobserved" },
          { kind: "write", paths: ["/w/docs/storage.md"] },
        ],
      },
    );
  });

  it("names a turn whose line was too long to read as truncated, not as fewer steps", async () => {
    // Longer than the 16 MiB a line may be: the reader passes it over.
    const long = called("msg_f", "Bash", { command: `echo ${"x".repeat(17 * 1024 * 1024)}` });
    const { start, end } = await transcript(
      "",
      `${called("msg_1", "Read", { file_path: "/w/docs/release.md" })}${long}`,
    );
    expect(await turnFileSteps({ provider: "claude", start, end, workingDirectory: "/w" })).toEqual(
      { status: "unknown", reason: "transcript_truncated" },
    );
  });
});
