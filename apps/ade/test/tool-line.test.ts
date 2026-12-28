import {
  type ConversationItem,
  lervoCommandIds,
  readLervoShellLine,
} from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { ToolLine } from "../src/features/conversation/view/ToolLine/ToolLine";
import {
  createToolLinesStore,
  ToolLinesProvider,
} from "../src/features/conversation/view/ToolLinesProvider/ToolLinesProvider";
import { everyMessage } from "./every-message";

type ToolItem = Extract<ConversationItem, { kind: "tool_activity" }>;

/** The line in a conversation whose `opened` lines are open, as the server renders it. */
const render = (item: ToolItem, opened: readonly string[] = []) =>
  renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage },
      createElement(
        ToolLinesProvider,
        { conversation: {}, opened },
        createElement(ToolLine, { item }),
      ),
    ),
  );

const tool = (fields: Partial<ToolItem["tool"]>, itemId = "i1"): ToolItem => ({
  kind: "tool_activity",
  itemId,
  createdAtMs: 1,
  state: "complete",
  tool: { name: "Edit", status: "succeeded", calls: 1, ...fields },
});

const edit = tool({
  detail: {
    subject: { kind: "path", text: "src/login.ts" },
    counts: { added: 2, removed: 1 },
    preview: {
      format: "diff",
      lines: ["@@ -3,1 +3,2 @@", "-export const maximum = 64;", "+export const maximum = 1024;"],
      omittedLines: 5,
      omittedAt: 3,
    },
  },
});

describe("tool lines", () => {
  it("shows the tool, what it acted on, and its result, closed until the user opens it", () => {
    const closed = render(edit);
    expect(closed).toContain("Edit");
    expect(closed).toContain("src/login.ts");
    expect(closed).toContain("+2");
    expect(closed).toContain("−1");
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).not.toContain("maximum = 1024");

    const opened = render(edit, ["i1"]);
    expect(opened).toContain('aria-expanded="true"');
    expect(opened).toMatch(/data-change="removed"[^>]*>-export const maximum = 64;/u);
    expect(opened).toMatch(/data-change="added"[^>]*>\+export const maximum = 1024;/u);
    expect(opened).toContain("5 more lines");
  });

  it("opens and closes each line on its own", () => {
    const store = createToolLinesStore();
    store.getState().toggle("i1");
    store.getState().toggle("i2");
    store.getState().toggle("i1");
    expect([...store.getState().opened]).toEqual(["i2"]);
  });

  it("shows a count without a preview as a plain line, and a failure as failed", () => {
    const read = render(
      tool({
        name: "Read",
        detail: { subject: { kind: "path", text: "src/login.ts" }, counts: { lines: 42 } },
      }),
    );
    expect(read).toContain("42 lines");
    expect(read).not.toContain('role="button"');
    const failed = render(
      tool({
        name: "Bash",
        status: "failed",
        detail: {
          subject: { kind: "command", text: "pnpm test" },
          preview: { format: "output", lines: ["Exit code 1"], omittedLines: 0, omittedAt: 1 },
        },
      }),
    );
    expect(failed).toContain("failed");
    expect(failed).toContain("pnpm test");
  });

  it("reads each count in the unit of what the call read, and a reported zero in words", () => {
    const end = (name: string, counts: NonNullable<ToolItem["tool"]["detail"]>["counts"]) =>
      render(tool({ name, detail: { subject: { kind: "path", text: "a" }, counts } })).match(
        /<span class="[^"]*result(?!Place)[^"]*">(.*?)<\/span>(?:<\/span>)+<\/div>/u,
      )?.[1];
    expect(end("Read", { kind: "image", width: 2000, height: 2000 })).toBe("Image, 2000 × 2000");
    expect(end("Read", { kind: "image" })).toBe("Image");
    expect(end("Read", { kind: "pdf" })).toBe("PDF");
    expect(end("Read", { kind: "notebook", cells: 3 })).toBe("3 cells");
    expect(end("Read", { kind: "notebook" })).toBe("Notebook");
    expect(end("Read", { kind: "unchanged" })).toBe("Unchanged");
    expect(end("Read", { lines: 5, startLine: 37, totalLines: 68 })).toBe("Lines 37–41 of 68");
    expect(end("Read", { lines: 1, startLine: 37, totalLines: 68 })).toBe("Line 37 of 68");
    expect(end("Read", { lines: 0, startLine: 170, totalLines: 167 })).toBe(
      "Nothing past line 167",
    );
    expect(end("Read", { lines: 0, startLine: 5, totalLines: 1 })).toBe("Nothing past line 1");
    expect(end("Read", { lines: 0 })).toBe("Empty");
    expect(end("Grep", { files: 427 })).toBe("427 files");
    expect(end("Grep", { files: 0 })).toBe("No files");
    expect(end("Grep", { lines: 60 })).toBe("60 lines");
    expect(end("Grep", { lines: 60, totalLines: 15_359 })).toBe("60 of 15,359 lines");
    expect(end("Grep", { matches: 16, files: 7 })).toBe("16 matches in 7 files");
    expect(end("Grep", { matches: 0 })).toBe("No matches");
    expect(end("Glob", { files: 196_203 })).toBe("196,203 files");
    expect(end("Glob", { files: 100, complete: false })).toBe("100+ files");
    expect(end("Read", {})).toBeUndefined();
  });

  it("shows a Lervo command as what Lervo did, opening to the exact command", () => {
    const call = (text: string, lervo: object, status: "succeeded" | "failed" = "succeeded") =>
      tool({
        name: "Bash",
        status,
        detail: { subject: { kind: "command", text }, lervo } as ToolItem["tool"]["detail"],
      });
    const search = call('lervo knowledge query "password limit login"', {
      command: "knowledge query",
      subject: "password limit login",
    });
    expect(render(search)).toContain("Searched for “password limit login”");
    expect(render(search)).not.toContain("Bash");
    const update = call("lervo workstream update --apply-now", { command: "workstream update" });
    expect(render(update)).toContain("Planned or applied a workstream update");
    expect(render(update)).toContain('aria-expanded="false"');
    expect(render(update, ["i1"])).toContain("lervo workstream update --apply-now");
    // The name column says Lervo, so the sentence never says it again (Mira, pli_4cd42f45): a
    // failure names the command alone and says so at the line's end.
    const failed = render(
      call("lervo workstream update", { command: "workstream update" }, "failed"),
    );
    expect(failed).toMatch(/>workstream update<\/span>/u);
    expect(failed).not.toMatch(/>lervo workstream update</u);
    expect(failed).toMatch(/data-status="failed"[^>]*>failed</u);
    expect(
      render(
        call("lervo workstream update --help", { command: "workstream update", flag: "help" }),
      ),
    ).toMatch(/Looked up the help for <span[^>]*>workstream update</u);
    expect(render(call("lervo --version", { command: "", flag: "version" }))).toContain(
      "Checked the version",
    );
    expect(render(call("lervo --help", { command: "", flag: "help" }))).toContain(
      "Looked up the commands",
    );
    const unknown = render(call("lervo garden prune", { command: "garden" }));
    expect(unknown).toMatch(/<span[^>]*>garden<\/span>/u);
    expect(unknown).not.toContain("Ran ");
    // A failed call names what was typed after lervo, its flag as the line spells it, never a help
    // lookup the parser only implies; a bare lervo names nothing (Mira, pli_045b3140; Orin,
    // pli_d38f64de). Each call comes from the real parser, as the core's does.
    const failedLine = (text: string) => {
      const parsed = readLervoShellLine(text, new Set(lervoCommandIds));
      if (parsed === undefined) throw new Error(text);
      return render(call(text, parsed.call, "failed"));
    };
    expect(failedLine("lervo --version")).toMatch(/>--version<\/span>/u);
    expect(failedLine("lervo work assign --help")).toMatch(/>work assign --help<\/span>/u);
    expect(failedLine("lervo -h")).toMatch(/>-h<\/span>/u);
    expect(failedLine("lervo role")).toMatch(/>role<\/span>/u);
    const bare = failedLine("lervo");
    expect(bare).not.toMatch(/--help|<span[^>]*>lervo<\/span>/u);
    expect(bare).toMatch(/data-status="failed"[^>]*>failed</u);
    expect(render(call("lervo doctor", { command: "doctor" }))).toContain("Ran a health check");
  });

  it("never says Lervo again after the name column says it", () => {
    const sentences = Object.entries(everyMessage)
      .filter(([id]) => id.startsWith("lervo.command.") || id.startsWith("conversation.lervo."))
      .filter(([, message]) => JSON.stringify(message).match(/lervo/iu) !== null)
      .map(([id]) => id);
    expect(sentences).toEqual([]);
  });

  it("reads a line that also ran other commands as what Lervo did, and opens to all of it", () => {
    const text =
      "lervo workstream current --context 2>&1 | head -80; echo ---; ls -la; ls docs; git log -5";
    const mixed = (status: "succeeded" | "failed") =>
      tool({
        name: "Bash",
        status,
        detail: {
          subject: { kind: "command", text },
          lervo: { command: "workstream current" },
          preview: { format: "output", lines: ["Revision 3"], omittedLines: 0, omittedAt: 1 },
        },
      });
    const closed = render(mixed("succeeded"));
    expect(closed).toContain("Read the workstream");
    for (const noise of ["Bash", "git log -5", "ls -la", "head -80"])
      expect(closed).not.toContain(noise);
    // Opened, the line shows the exact command it ran.
    expect(render(mixed("succeeded"), ["i1"])).toContain("| head -80; echo ---; ls -la");
    // A failure is the line's, since either part may have failed.
    const failed = render(mixed("failed"));
    expect(failed).not.toMatch(/lervo workstream current<\/span> failed/u);
    expect(failed).toMatch(/data-status="failed">failed/u);
  });

  it("shows what a Lervo search found: its count on the line, its documents when opened", () => {
    const search = tool({
      name: "Bash",
      detail: {
        subject: { kind: "command", text: 'lervo knowledge query "login limits"' },
        lervo: {
          command: "knowledge query",
          subject: "login limits",
          found: 12,
          hits: [
            { title: "Login security", path: "docs/specs/security.md", freshness: "current" },
            {
              title: "Keep limits in one module",
              path: "docs/decisions/0412.md",
              freshness: "stale",
            },
          ],
        },
      },
    });
    const closed = render(search);
    expect(closed).toContain("Searched for “login limits”");
    expect(closed).toContain("12 found");
    expect(closed).not.toContain("Login security");
    const opened = render(search, ["i1"]);
    expect(opened).toContain("lervo knowledge query &quot;login limits&quot;");
    expect(opened).toContain("Login security");
    expect(opened).toContain("docs/decisions/0412.md");
    // Only a stale document says so, and the rest of the count shows as more.
    expect(opened.match(/>stale</gu)).toHaveLength(1);
    expect(opened).toContain("10 more");
  });

  it("has a sentence for every Lervo command", () => {
    const missing: string[] = [];
    for (const command of lervoCommandIds) {
      const html = renderToStaticMarkup(
        createElement(
          IntlProvider,
          {
            locale: "en",
            messages: everyMessage,
            onError: () => missing.push(command),
          },
          createElement(
            ToolLinesProvider,
            { conversation: {} },
            createElement(ToolLine, {
              item: tool({
                name: "Bash",
                detail: {
                  subject: { kind: "command", text: `lervo ${command}` },
                  lervo: { command },
                },
              }),
            }),
          ),
        ),
      );
      expect(html, command).not.toContain("lervo.command.");
    }
    expect(missing).toEqual([]);
  });

  it("shows a line stored before details existed by its tool and status", () => {
    // It lines up with the others: the caret's place, then the tool's name as theirs reads.
    expect(render(tool({ name: "Read", calls: 3 }))).toMatch(
      /class="_caret[^"]*"><\/span>(?:<span[^>]*>)+<span class="_name[^"]*">Read<\/span> · 3 calls/u,
    );
    expect(render(tool({ name: "Bash", status: "failed" }))).toMatch(
      /data-status="failed"><span class="_name[^"]*">Bash<\/span> failed/u,
    );
  });
});
