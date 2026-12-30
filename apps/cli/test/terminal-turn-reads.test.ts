// ADR-0852, section 5, as ADR-0874 amends it: what a closing turn read and wrote, in order.
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { TranscriptPosition } from "@lervo/repository-knowledge-runtime";

import { turnFileSteps, turnLoaded } from "../src/terminal-turn-reads.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

/**
 * Claude Code's transcript lines for a tool call of the assistant message `id` and the result the
 * call got, or the call alone when `result` is null.
 */
const called = (
  id: string,
  name: string,
  input: Record<string, unknown>,
  result: { content: string; is_error?: true } | null = { content: "1\tshown" },
) =>
  [
    {
      type: "assistant",
      message: { id, content: [{ type: "tool_use", id: `tu_${id}`, name, input }] },
    },
    ...(result === null
      ? []
      : [
          {
            type: "user",
            message: { content: [{ type: "tool_result", tool_use_id: `tu_${id}`, ...result }] },
          },
        ]),
  ]
    .map((line) => `${JSON.stringify(line)}\n`)
    .join("");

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
  it("reads file tool reads and writes in order, and no read from output that shows no source", async () => {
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
      sources: [],
      changed: [],
    });
    expect(steps).toEqual({
      status: "observed",
      unjudged: [],
      steps: [
        { kind: "read", paths: ["/work/repo/docs/release.md"] },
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
      sources: [],
      changed: [],
    });
    expect(steps).toEqual({ status: "observed", unjudged: [], steps: [] });
    expect(turnLoaded(steps, selected, checkout)).toEqual({
      origin: "agent_read",
      status: "observed",
      documentIds: [],
      readCount: 0,
    });
  });

  it("never counts a read or write that failed, was refused, or got no result (ADR-0852, section 5)", async () => {
    // Orin's cases from the review of #1903 at 12d0f0518, a refused edit, and Bora's edit that ran
    // and failed from the review of #1905 at 5c1b18b19.
    const checkout = "/work/repo";
    const read = { file_path: "/work/repo/docs/release.md" };
    const { start, end } = await transcript(
      "",
      [
        called("msg_1", "Read", read, {
          content: "File content (41234 tokens) exceeds maximum allowed tokens (25000).",
          is_error: true,
        }),
        called("msg_2", "Read", read, {
          content: "Permission to use Read has been denied.",
          is_error: true,
        }),
        called(
          "msg_3",
          "Edit",
          { file_path: "/work/repo/docs/storage.md" },
          {
            content: "Permission to use Edit has been denied.",
            is_error: true,
          },
        ),
        called("msg_4", "Read", read, null),
        called(
          "msg_5",
          "Edit",
          { file_path: "/work/repo/docs/storage.md" },
          {
            content:
              "<tool_use_error>File has not been read yet. Read it first before writing to it.</tool_use_error>",
            is_error: true,
          },
        ),
      ].join(""),
    );
    const steps = await turnFileSteps({
      provider: "claude",
      start,
      end,
      workingDirectory: checkout,
      sources: [],
      changed: [],
    });
    expect(steps).toEqual({ status: "observed", unjudged: [], steps: [] });
    expect(turnLoaded(steps, selected, checkout)).toMatchObject({ documentIds: [], readCount: 0 });
  });

  it("orders a read before an edit that failed and the same edit made again as read, then write", async () => {
    // Bora's order from the review of #1905 at 5c1b18b19: the failed edit wrote nothing, so the
    // read that follows it still comes before the path was first edited.
    const storage = "/work/repo/src/storage.ts";
    const { start, end } = await transcript(
      "",
      [
        called(
          "msg_1",
          "Edit",
          { file_path: storage },
          {
            content: "<tool_use_error>File has not been read yet.</tool_use_error>",
            is_error: true,
          },
        ),
        called("msg_2", "Read", { file_path: "/work/repo/docs/storage.md" }),
        called("msg_3", "Edit", { file_path: storage }, { content: "The file has been updated." }),
      ].join(""),
    );
    expect(
      await turnFileSteps({
        provider: "claude",
        start,
        end,
        workingDirectory: "/work/repo",
        sources: [],
        changed: [],
      }),
    ).toEqual({
      status: "observed",
      unjudged: [],
      steps: [
        { kind: "read", paths: ["/work/repo/docs/storage.md"] },
        { kind: "write", paths: [storage] },
      ],
    });
  });

  it("counts a patch as written only when the provider marked its result as no error", async () => {
    // Codex marks a patch item completed or failed; a direct call's output carries no mark, so it
    // only may have written its path.
    const patch = (path: string) => `*** Begin Patch\n*** Add File: ${path}\n+x\n*** End Patch`;
    const event = (item: Record<string, unknown>) =>
      `${JSON.stringify({
        timestamp: "2026-12-08T10:00:04.000Z",
        type: "event_msg",
        payload: { type: "item_completed", thread_id: "thread-1", turn_id: "turn-1", item },
      })}\n`;
    const direct = (id: string, input: string, output: string) =>
      [
        { type: "custom_tool_call", status: "completed", call_id: id, name: "apply_patch", input },
        { type: "custom_tool_call_output", call_id: id, output },
      ]
        .map(
          (payload) =>
            `${JSON.stringify({ timestamp: "2026-12-08T10:00:01.000Z", type: "response_item", payload })}\n`,
        )
        .join("");
    const change = (id: string, path: string, status: string) =>
      event({ type: "FileChange", id, changes: { [path]: { type: "add", content: "x" } }, status });
    const { start, end } = await transcript(
      "",
      [
        change("p1", "/work/repo/failed.ts", "failed"),
        direct("p2", patch("/work/repo/unmarked.ts"), "Success."),
        change("p3", "/work/repo/written.ts", "completed"),
      ].join(""),
    );
    expect(
      await turnFileSteps({
        provider: "codex",
        start,
        end,
        workingDirectory: "/work/repo",
        sources: [],
        changed: [],
      }),
    ).toEqual({
      status: "observed",
      unjudged: [],
      steps: [
        { kind: "unproven_write", paths: ["/work/repo/unmarked.ts"] },
        { kind: "write", paths: ["/work/repo/written.ts"] },
      ],
    });
  });

  it("counts a refused shell command as no step, and keeps one that ran and failed", async () => {
    // The failed command still ran: it may have written anything. Its output shows no selected
    // source, so it read nothing the turn is judged on.
    const { start, end } = await transcript(
      "",
      [
        called(
          "msg_1",
          "Bash",
          { command: "cat docs/release.md" },
          { content: "Permission to use Bash has been denied.", is_error: true },
        ),
        called(
          "msg_2",
          "Bash",
          { command: "cat docs/storage.md; false" },
          { content: "Exit code 1", is_error: true },
        ),
      ].join(""),
    );
    expect(
      await turnFileSteps({
        provider: "claude",
        start,
        end,
        workingDirectory: "/work/repo",
        sources: [],
        changed: [],
      }),
    ).toEqual({
      status: "observed",
      unjudged: [],
      steps: [{ kind: "unbounded_write" }],
    });
  });

  it("never counts a path a shell command names as written: it only may write it (ADR-0860)", async () => {
    // `git log` is neither a plain read nor an action, so the pre-tool hook holds it as a possible
    // write of the words it names; it ran without error, and still nothing proves it wrote them,
    // and nothing bounds what it may have written to them.
    const { start, end } = await transcript(
      "",
      called("msg_1", "Bash", { command: "git log -- docs/a.md" }, { content: "commit 1" }),
    );
    expect(
      await turnFileSteps({
        provider: "claude",
        start,
        end,
        workingDirectory: "/work/repo",
        sources: [],
        changed: [],
      }),
    ).toEqual({
      status: "observed",
      unjudged: [],
      steps: [{ kind: "unbounded_write" }],
    });
  });

  it("keeps where a shell command may have written any path, even when it failed (pli_bb129cd6, pli_ab411afb)", async () => {
    // `prettier --write` may rewrite files before the rules are read, whether it names a file, a
    // directory, `.`, a glob, or nothing; one that exits non-zero may still have written, so the
    // point stays.
    const commands = [
      "npx prettier --write apps/x.ts",
      "npx prettier --write apps/cli/src",
      "npx prettier --write .",
      "sed -i '' s/a/b/ apps/cli/src/*.ts",
      "pnpm eslint --fix apps/cli",
      "git checkout -- apps/cli",
      "pnpm format",
    ];
    for (const command of commands) {
      const { start, end } = await transcript(
        "",
        [
          called("msg_1", "Bash", { command }, { content: "Exit code 2", is_error: true }),
          called("msg_2", "Read", { file_path: "/work/repo/docs/rules.md" }),
        ].join(""),
      );
      expect(
        await turnFileSteps({
          provider: "claude",
          start,
          end,
          workingDirectory: "/work/repo",
          sources: [],
          changed: [],
        }),
        command,
      ).toEqual({
        status: "observed",
        unjudged: [],
        steps: [{ kind: "unbounded_write" }, { kind: "read", paths: ["/work/repo/docs/rules.md"] }],
      });
    }
  });

  it("observes a turn that read nothing as zero reads, not as unknown", async () => {
    const { start, end } = await transcript("", called("msg_1", "Bash", { command: "ls" }));
    const steps = await turnFileSteps({
      provider: "claude",
      start,
      end,
      workingDirectory: "/w",
      sources: [],
      changed: [],
    });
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
      turnFileSteps({
        provider: "claude",
        start,
        end,
        workingDirectory: root,
        sources: [],
        changed: [],
        ...input,
      });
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
    // A call longer than a chunk to a tool that is not a file tool and shows no source: no step, so
    // the chunks alone decide the steps (a shell command's words may be writes).
    const filler = called("msg_f", "WebFetch", {
      url: "https://example.com",
      prompt: "x".repeat(2 * 1024 * 1024),
    });
    const { start, end } = await transcript(
      called("msg_0", "Read", { file_path: "/w/docs/earlier.md" }),
      [
        called("msg_1", "Read", { file_path: "/w/docs/release.md" }),
        filler,
        called("msg_2", "Write", { file_path: "/w/docs/storage.md", content: "b" }),
      ].join(""),
    );
    expect(
      await turnFileSteps({
        provider: "claude",
        start,
        end,
        workingDirectory: "/w",
        sources: [],
        changed: [],
      }),
    ).toEqual({
      status: "observed",
      unjudged: [],
      steps: [
        { kind: "read", paths: ["/w/docs/release.md"] },
        { kind: "write", paths: ["/w/docs/storage.md"] },
      ],
    });
  });

  it("pairs a call with a result the next chunk records", async () => {
    // A result longer than a chunk ends in a later chunk than its call's line.
    const { start, end } = await transcript(
      "",
      called(
        "msg_1",
        "Read",
        { file_path: "/w/docs/release.md" },
        { content: `1\t${"x".repeat(2 * 1024 * 1024)}` },
      ),
    );
    expect(
      await turnFileSteps({
        provider: "claude",
        start,
        end,
        workingDirectory: "/w",
        sources: [],
        changed: [],
      }),
    ).toEqual({
      status: "observed",
      unjudged: [],
      steps: [{ kind: "read", paths: ["/w/docs/release.md"] }],
    });
  });

  it("names a turn whose line was too long to read as truncated, not as fewer steps", async () => {
    // Longer than the 16 MiB a line may be: the reader passes it over.
    const long = called("msg_f", "Bash", { command: `echo ${"x".repeat(17 * 1024 * 1024)}` });
    const { start, end } = await transcript(
      "",
      `${called("msg_1", "Read", { file_path: "/w/docs/release.md" })}${long}`,
    );
    expect(
      await turnFileSteps({
        provider: "claude",
        start,
        end,
        workingDirectory: "/w",
        sources: [],
        changed: [],
      }),
    ).toEqual({ status: "unknown", reason: "transcript_truncated" });
  });
});

describe("a selected source a call showed the model (ADR-0874)", () => {
  const storageText = [
    "# Storage",
    "",
    "The store keeps one writer per project and versions every change it accepts.",
    "A reader opens the store read-only and never takes the writer lease.",
    "A damaged record reads as unknown, never as absent or as held.",
  ].join("\n");

  async function checkout() {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-shown-"));
    roots.push(root);
    await mkdir(resolve(root, "docs"));
    await writeFile(resolve(root, "docs/storage.md"), storageText);
    await writeFile(resolve(root, "docs/short.md"), "# Short\n\nTiny.\n");
    return {
      root,
      storage: resolve(root, "docs/storage.md"),
      short: resolve(root, "docs/short.md"),
      gone: resolve(root, "docs/gone.md"),
    };
  }

  it("reads a source whatever call showed its lines, and not one a call only named", async () => {
    const repo = await checkout();
    const numbered = storageText
      .split("\n")
      .map((line, at) => `${at + 1}\t${line}`)
      .join("\n");
    const { start, end } = await transcript(
      "",
      [
        // A search hit shows one line: not read.
        called(
          "msg_1",
          "Bash",
          { command: "grep -n writer docs/storage.md" },
          { content: `3:${storageText.split("\n")[2]}` },
        ),
        // A command that failed still showed the model its output.
        called(
          "msg_2",
          "Bash",
          { command: "cat -n docs/storage.md; false" },
          { content: `${numbered}\nExit code 1`, is_error: true },
        ),
      ].join(""),
    );
    const steps = await turnFileSteps({
      provider: "claude",
      start,
      end,
      workingDirectory: repo.root,
      sources: [repo.storage],
      changed: [],
    });
    expect(steps).toEqual({
      status: "observed",
      steps: [{ kind: "unbounded_write" }, { kind: "read", paths: [repo.storage] }],
      unjudged: [],
    });
    expect(
      turnLoaded(steps, [{ path: "docs/storage.md", documentId: "doc_storage" }], repo.root),
    ).toEqual({
      origin: "agent_read",
      status: "observed",
      documentIds: ["doc_storage"],
      readCount: 1,
    });
  });

  it("tells a source's part that names a changed path apart from the source (ADR-1132)", async () => {
    const repo = await checkout();
    const changed = "apps/cli/src/store.ts";
    const other = "apps/cli/src/lease.ts";
    const row = `| \`${changed}\` | Opens the store for its one writer and closes it again. |`;
    await writeFile(
      repo.storage,
      [storageText, "", row, `| \`${other}\` | Names the holder of the writer lease. |`].join("\n"),
    );
    const seen = async (content: string) => {
      const { start, end } = await transcript(
        "",
        called("msg_1", "Bash", { command: "grep -n store.ts docs/storage.md" }, { content }),
      );
      const steps = await turnFileSteps({
        provider: "claude",
        start,
        end,
        workingDirectory: repo.root,
        sources: [repo.storage],
        changed: [changed],
      });
      expect(
        turnLoaded(steps, [{ path: "docs/storage.md", documentId: "doc_storage" }], repo.root),
      ).toMatchObject({ documentIds: [], readCount: 0 });
      return steps;
    };
    const place = { source: repo.storage, names: changed };
    expect(await seen(`7:${row}`)).toEqual({
      status: "observed",
      steps: [{ kind: "part_read", ...place }],
      unjudged: [],
    });
    // Cut short: the rest of the row never came back.
    expect(await seen(`7:${row.slice(0, 60)}`)).toMatchObject({
      steps: [{ kind: "possible_part_read", ...place }],
    });
    // A later part that names the path is one too.
    await writeFile(
      repo.storage,
      `${await readFile(repo.storage, "utf8")}\n\nOnly ${changed} may.`,
    );
    expect(await seen(`10:Only ${changed} may.`)).toMatchObject({
      steps: [{ kind: "part_read", ...place }],
    });
    // Another file's row, or the path alone, is not the part.
    expect(await seen(`8:| \`${other}\` | Names the holder of the writer lease. |`)).toMatchObject({
      steps: [],
    });
    expect(await seen(`docs/storage.md names ${changed}`)).toMatchObject({ steps: [] });
  });

  describe("a part whose rule stands on another line than the path (ADR-1132)", () => {
    const changed = "apps/cli/src/store.ts";
    const rule = "Never open the store twice from any other place,";
    const seen = async (body: string, content: string, changes = changed) => {
      const repo = await checkout();
      await writeFile(repo.storage, `${storageText}\n\n${body}\n`);
      const { start, end } = await transcript(
        "",
        called("msg_1", "Bash", { command: "grep -rn store.ts docs" }, { content }),
      );
      const steps = await turnFileSteps({
        provider: "claude",
        start,
        end,
        workingDirectory: repo.root,
        sources: [repo.storage],
        changed: [changes],
      });
      return steps.status === "observed"
        ? {
            kinds: steps.steps
              .map((step) => step.kind)
              .filter((kind) => kind.endsWith("part_read")),
            unjudged: steps.unjudged.length,
          }
        : steps;
    };
    it.each([
      ["a wrapped paragraph", [rule, "says the owner of the file", `\`${changed}\`.`], 2],
      ["a wrapped item", [`- ${rule}`, `  than \`${changed}\`.`], 1],
      ["an item over its rules", [`- \`${changed}\`:`, `  - ${rule}`], 0],
      ["a heading over its rule", [`## \`${changed}\``, "", rule], 0],
    ])("does not know whether %s was read from the line of the path", async (_what, body, at) => {
      const line = `docs/storage.md:9:${body[at]}`;
      expect(await seen(body.join("\n"), line)).toEqual({
        kinds: ["possible_part_read"],
        unjudged: 0,
      });
    });
    it("takes a wrapped part as read once all of it was shown, and not before", async () => {
      const body = [
        rule,
        "and close it before the lease ends,",
        "as every writer of it does",
        `in ${changed}.`,
      ];
      const shown = (lines: readonly string[]) => seen(body.join("\n"), lines.join("\n"));
      expect(await shown(body)).toEqual({ kinds: ["part_read"], unjudged: 0 });
      expect(await shown(body.slice(0, 3))).toEqual({ kinds: [], unjudged: 0 });
      expect(await shown(body.slice(1))).toEqual({ kinds: ["possible_part_read"], unjudged: 0 });
    });
    it("takes a part as read whose first line names the path, once the rest was shown too", async () => {
      const body = [
        `Only ${changed} may open the store,`,
        "and it closes it before the lease ends.",
      ];
      expect(await seen(body.join("\n"), body.join("\n"))).toEqual({
        kinds: ["part_read"],
        unjudged: 0,
      });
    });
    it("does not leave a source unjudged for a short line of a part it can judge", async () => {
      const body = `${rule} says the owner of\n\`src/a.ts\`.`;
      expect(await seen(body, "nothing of it", "src/a.ts")).toEqual({ kinds: [], unjudged: 0 });
      expect(await seen("- `src/a.ts`", "", "src/a.ts")).toEqual({ kinds: [], unjudged: 1 });
    });
  });

  it("keeps a source unjudged when its part is too short to be told from other text", async () => {
    const repo = await checkout();
    await writeFile(repo.storage, `${storageText}\n\n- \`src/a.ts\`\n`);
    const { start, end } = await transcript("", called("msg_1", "Bash", { command: "ls" }));
    const input = { provider: "claude" as const, start, end, workingDirectory: repo.root };
    expect(
      await turnFileSteps({ ...input, sources: [repo.storage], changed: ["src/a.ts"] }),
    ).toEqual({ status: "observed", steps: [], unjudged: [repo.storage] });
  });

  it("keeps a source shown only inside other text apart from a read, and out of loaded", async () => {
    const repo = await checkout();
    const lease = [
      "The lease names its holder and the time it ends.",
      ...storageText.split("\n").slice(2),
    ];
    const leasePath = resolve(repo.root, "docs/lease.md");
    await writeFile(leasePath, lease.join("\n"));
    // The lines after the first follow another counted line: a copy inside another document, or
    // the source after a file name; the text cannot tell which.
    const { start, end } = await transcript(
      "",
      called(
        "msg_1",
        "Bash",
        { command: "cat docs/notes.md" },
        {
          content: ["The notes quote the lease decision below.", ...lease.slice(1)].join("\n"),
        },
      ),
    );
    const steps = await turnFileSteps({
      provider: "claude",
      start,
      end,
      workingDirectory: repo.root,
      sources: [leasePath],
      changed: [],
    });
    expect(steps).toEqual({
      status: "observed",
      steps: [{ kind: "possible_read", paths: [leasePath] }],
      unjudged: [],
    });
    expect(
      turnLoaded(steps, [{ path: "docs/lease.md", documentId: "doc_lease" }], repo.root),
    ).toEqual({ origin: "agent_read", status: "observed", documentIds: [], readCount: 0 });
  });

  it("keeps a source whose lines a call cut short apart from a read", async () => {
    const repo = await checkout();
    const storagePath = resolve(repo.root, "docs/storage.md");
    const { start, end } = await transcript(
      "",
      called(
        "msg_1",
        "Bash",
        { command: "cut -c1-24 docs/storage.md" },
        {
          content: storageText
            .split("\n")
            .map((line) => line.slice(0, 24))
            .join("\n"),
        },
      ),
    );
    expect(
      await turnFileSteps({
        provider: "claude",
        start,
        end,
        workingDirectory: repo.root,
        sources: [storagePath],
        changed: [],
      }),
    ).toEqual({
      status: "observed",
      // The hook does not model `cut`, so the call may also have written any path (ADR-0860).
      steps: [{ kind: "unbounded_write" }, { kind: "possible_read", paths: [storagePath] }],
      unjudged: [],
    });
  });

  it("puts a call's shown read after its own writes", async () => {
    // The output came after the command ran, so whatever it wrote came first.
    const repo = await checkout();
    const { start, end } = await transcript(
      "",
      called(
        "msg_1",
        "Bash",
        { command: "sed -i '' s/a/b/ src/x.ts && cat docs/storage.md" },
        { content: storageText },
      ),
    );
    expect(
      await turnFileSteps({
        provider: "claude",
        start,
        end,
        workingDirectory: repo.root,
        sources: [repo.storage],
        changed: [],
      }),
    ).toEqual({
      status: "observed",
      steps: [
        { kind: "unbounded_write" },
        { kind: "write", paths: [resolve(repo.root, "src/x.ts")] },
        { kind: "read", paths: [repo.storage] },
      ],
      unjudged: [],
    });
  });

  it("names a source it cannot read, or that has no line long enough, as unjudged", async () => {
    const repo = await checkout();
    const { start, end } = await transcript(
      "",
      called("msg_1", "Read", { file_path: repo.short }, { content: "1\t# Short" }),
    );
    expect(
      await turnFileSteps({
        provider: "claude",
        start,
        end,
        workingDirectory: repo.root,
        sources: [repo.storage, repo.short, repo.gone, repo.storage],
        changed: [],
      }),
    ).toEqual({
      status: "observed",
      steps: [{ kind: "read", paths: [repo.short] }],
      unjudged: [repo.gone, repo.short].sort(),
    });
  });

  it("reads a Codex shell command's output the same way", async () => {
    const repo = await checkout();
    const item = (payload: Record<string, unknown>) =>
      `${JSON.stringify({ timestamp: "2026-12-08T10:00:01.000Z", type: "response_item", payload })}\n`;
    const { start, end } = await transcript(
      "",
      [
        item({
          type: "function_call",
          call_id: "c1",
          name: "exec_command",
          arguments: JSON.stringify({ cmd: "sed -n 1,20p docs/storage.md" }),
        }),
        item({ type: "function_call_output", call_id: "c1", output: storageText }),
      ].join(""),
    );
    const steps = await turnFileSteps({
      provider: "codex",
      start,
      end,
      workingDirectory: repo.root,
      sources: [repo.storage],
      changed: [],
    });
    expect(steps).toMatchObject({ status: "observed", unjudged: [] });
    expect(steps.status === "observed" && steps.steps.at(-1)).toEqual({
      kind: "read",
      paths: [repo.storage],
    });
  });
});
