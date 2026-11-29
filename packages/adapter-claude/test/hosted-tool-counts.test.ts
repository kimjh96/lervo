// Each case is shaped like a Claude Code result observed in real transcripts (2026-11-30), where
// the tool line had shown an invented or wrong count.
import { describe, expect, it } from "vitest";

import { claudeToolDetail } from "../src/hosted-tool-detail.js";

const places = { workingDirectory: "/work/repo", home: "/home/me" };
const succeeded = (content: unknown, structured?: unknown) => ({
  content,
  failed: false,
  structured,
});
const read = (filePath: string, content: unknown, structured?: unknown) =>
  claudeToolDetail(
    { name: "Read", input: { file_path: filePath } },
    succeeded(content, structured),
    places,
  )?.counts;
const listing = (count: number) =>
  Array.from({ length: count }, (_, index) => `/work/repo/docs/${index}.md`);

describe("Claude Code read counts", () => {
  it("shows an image as its size, never as lines", () => {
    expect(
      read("/work/repo/shot.png", [{ type: "image", source: { type: "base64", data: "iVBO" } }], {
        type: "image",
        file: {
          base64: "iVBO",
          type: "image/png",
          originalSize: 445_794,
          dimensions: {
            originalWidth: 2000,
            originalHeight: 2000,
            displayWidth: 2000,
            displayHeight: 2000,
          },
        },
      }),
    ).toEqual({ kind: "image", width: 2000, height: 2000 });
  });

  it("shows a PDF as a PDF, without a page count Claude Code does not report", () => {
    expect(
      read("/work/repo/spec.pdf", [{ type: "text", text: "PDF file read: spec.pdf\nline\nline" }], {
        type: "pdf",
        file: { filePath: "/work/repo/spec.pdf", base64: "JVBE", originalSize: 52_812 },
      }),
    ).toEqual({ kind: "pdf" });
  });

  it("shows a notebook by its cells", () => {
    expect(
      read("/work/repo/a.ipynb", "cells", {
        type: "notebook",
        file: { filePath: "/work/repo/a.ipynb", cells: [{}, {}, {}] },
      }),
    ).toEqual({ kind: "notebook", cells: 3 });
    expect(read("/work/repo/a.ipynb", "cells", { type: "notebook", file: {} })).toEqual({
      kind: "notebook",
    });
  });

  it("shows an unchanged file as unchanged, not its stub as a line", () => {
    expect(
      read(
        "/work/repo/a.ts",
        "Wasted call — file unchanged since your last Read. Refer to that earlier tool_result instead.",
        { type: "file_unchanged", file: { filePath: "/work/repo/a.ts" } },
      ),
    ).toEqual({ kind: "unchanged" });
  });

  it("names the range and the length of a partial read", () => {
    expect(
      read("/work/repo/a.ts", "37\ta\n38\tb\n39\tc\n40\td\n41\te\n", {
        type: "text",
        file: {
          filePath: "/work/repo/a.ts",
          content: "a\nb\nc\nd\ne",
          numLines: 5,
          startLine: 37,
          totalLines: 68,
        },
      }),
    ).toEqual({ lines: 5, startLine: 37, totalLines: 68 });
    // A read of one line, with a limit of 1.
    expect(
      read("/work/repo/a.ts", "37\ta\n", {
        type: "text",
        file: { content: "a", numLines: 1, startLine: 37, totalLines: 68 },
      }),
    ).toEqual({ lines: 1, startLine: 37, totalLines: 68 });
    // The size cap cut the read from its first line.
    expect(
      read("/work/repo/a.ts", "…", {
        type: "text",
        file: {
          content: "…",
          numLines: 612,
          startLine: 1,
          totalLines: 733,
          truncatedByTokenCap: true,
        },
      }),
    ).toEqual({ lines: 612, startLine: 1, totalLines: 733 });
    expect(
      read("/work/repo/a.ts", "1\ta\n2\tb\n", {
        type: "text",
        file: { content: "a\nb", numLines: 2, startLine: 1, totalLines: 2 },
      }),
    ).toEqual({ lines: 2 });
  });

  it("tells a read past the end from an empty file", () => {
    expect(
      read(
        "/work/repo/a.txt",
        "<system-reminder>Warning: the file exists but is shorter than the provided offset (170). The file has 167 lines.</system-reminder>",
        { type: "text", file: { content: "", numLines: 0, startLine: 170, totalLines: 167 } },
      ),
    ).toEqual({ lines: 0, startLine: 170, totalLines: 167 });
    expect(
      read(
        "/work/repo/empty.txt",
        "<system-reminder>Warning: the file exists but the contents are empty.</system-reminder>",
        { type: "text", file: { content: "", numLines: 0, startLine: 1, totalLines: 0 } },
      ),
    ).toEqual({ lines: 0 });
  });

  it("counts no lines it does not know, and leaves out notices without a structured result", () => {
    expect(
      read("/work/repo/shot.png", [{ type: "image", source: { data: "iVBO" } }]),
    ).toBeUndefined();
    expect(
      read("/work/repo/a.ts", "Wasted call — file unchanged since your last Read."),
    ).toBeUndefined();
    expect(
      read(
        "/work/repo/a.ts",
        "1\ta\n2\tb\n\n<system-reminder>\nWhenever you read a file, consider it.\n</system-reminder>\n",
      ),
    ).toEqual({ lines: 2 });
  });
});

describe("Claude Code search counts", () => {
  const grep = (input: Record<string, unknown>, content: string, structured?: unknown) =>
    claudeToolDetail(
      { name: "Grep", input: { pattern: "maximum", ...input } },
      succeeded(content, structured),
      places,
    );

  it("counts every file a file search matched, past its limit, and previews those listed", () => {
    const files = listing(1);
    const detail = grep({ head_limit: 1 }, `Found 427 files limit: 1\n${files.join("\n")}`, {
      mode: "files_with_matches",
      filenames: files,
      numFiles: 1,
      totalFiles: 427,
      appliedLimit: 1,
    });
    expect(detail?.counts).toEqual({ files: 427 });
    expect(detail?.preview?.lines).toEqual(["docs/0.md"]);
  });

  it("counts a content search's lines, with their total when a limit cut them", () => {
    const output = Array.from({ length: 60 }, (_, index) => `docs/a.md-${index}-context`);
    const content = `${output.join("\n")}\n\n[Showing results with pagination = limit: 60]`;
    const detail = grep({ output_mode: "content", head_limit: 60, "-C": 2 }, content, {
      mode: "content",
      numFiles: 0,
      filenames: [],
      content: output.join("\n"),
      numLines: 60,
      totalLines: 15_359,
      appliedLimit: 60,
    });
    expect(detail?.counts).toEqual({ lines: 60, totalLines: 15_359 });
    expect(detail?.preview?.lines.at(-1)).toBe("docs/a.md-59-context");
  });

  it("counts a count search's matches and their files, and a reported zero", () => {
    expect(
      grep({ output_mode: "count" }, "docs/a.md:9\ndocs/b.md:7", {
        mode: "count",
        numFiles: 7,
        filenames: [],
        content: "docs/a.md:9\ndocs/b.md:7",
        numMatches: 16,
      })?.counts,
    ).toEqual({ matches: 16, files: 7 });
    expect(
      grep({}, "No files found", {
        mode: "files_with_matches",
        filenames: [],
        numFiles: 0,
        totalFiles: 0,
      }),
    ).toEqual({ subject: { kind: "pattern", text: "maximum" }, counts: { files: 0 } });
    expect(
      grep({ output_mode: "content" }, "No matches found", {
        mode: "content",
        numFiles: 0,
        filenames: [],
        content: "",
        numLines: 0,
        totalLines: 0,
      })?.counts,
    ).toEqual({ matches: 0 });
  });

  it("counts no files a search without a structured result did not list", () => {
    expect(grep({}, "No files found")).toEqual({ subject: { kind: "pattern", text: "maximum" } });
    expect(grep({ output_mode: "content" }, "No matches found")?.counts).toBeUndefined();
  });

  it("counts every file a cut Glob found when its count is complete, or those listed with more", () => {
    const glob = (content: string, structured?: unknown) =>
      claudeToolDetail(
        { name: "Glob", input: { pattern: "**/*" } },
        succeeded(content, structured),
        places,
      );
    const files = listing(100);
    const notice =
      "(Showing 100 of 196203 matching files; 196103 more are not listed. Narrow the pattern or path to see the rest.)";
    const complete = glob([...files, notice].join("\n"), {
      filenames: files,
      durationMs: 441,
      numFiles: 100,
      truncated: true,
      totalMatches: 196_203,
      countIsComplete: true,
    });
    expect(complete?.counts).toEqual({ files: 196_203 });
    expect(complete?.preview?.lines.at(-1)).toBe("docs/99.md");
    expect(
      glob(
        [...files, "(Results are truncated. Consider using a more specific path or pattern.)"].join(
          "\n",
        ),
        {
          filenames: files,
          durationMs: 25,
          numFiles: 100,
          truncated: true,
        },
      )?.counts,
    ).toEqual({ files: 100, complete: false });
    expect(
      glob("No files found", {
        filenames: [],
        durationMs: 53,
        numFiles: 0,
        truncated: false,
        totalMatches: 0,
        countIsComplete: true,
      })?.counts,
    ).toEqual({ files: 0 });
    expect(glob("No files found")?.counts).toBeUndefined();
  });
});
