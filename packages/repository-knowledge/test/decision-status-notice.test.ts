import { describe, expect, it } from "vitest";

import {
  citedDecisionNumbers,
  decisionsLeftProposed,
  decisionsLeftProposedText,
  type DecisionLandingChange,
} from "../src/index.js";
import { documentHeaderStatusNote } from "../src/document-header-grammar.js";

const PATH = "docs/decisions/0001-wait.md";
const CODE = "packages/core/src/wait.ts";
const text = (status: string, body = "A caller waits.") =>
  `# ADR-0001: Wait\n\nStatus: ${status}\n\n## Decision\n\n${body}\n`;
const record = (content: string, path = PATH, adr: string | null = "0001") => ({
  path,
  adr,
  content,
});
const change = (paths: string[], cited: [string, string][] = []): DecisionLandingChange => ({
  paths: new Set(paths),
  code: new Set(paths.filter((path) => !path.endsWith(".md"))),
  cited: new Map(cited),
});

describe("what a Status line says is missing (ADR-0990)", () => {
  it.each([
    ["`proposed` (step 2 is not built)", "step 2 is not built"],
    ["proposed (step 2 (the reader) is not built)", "step 2 (the reader) is not built"],
    ["`proposed` (waits for [ADR-0002](0002-limit.md))", "waits for [ADR-0002](0002-limit.md)"],
    ["`proposed`", null],
    ["`proposed` ()", null],
    ["`proposed`, more or less", null],
  ])("reads %s", (status, note) => {
    expect(documentHeaderStatusNote(text(status))).toBe(note);
  });

  it("reads no note from the body", () => {
    expect(documentHeaderStatusNote("# T\n\n## Part\n\nStatus: `proposed` (later)\n")).toBeNull();
  });
});

describe("decision records left proposed (ADR-0990)", () => {
  it("names a proposed record that an added code line cites", () => {
    expect(
      decisionsLeftProposed([record(text("`proposed`"))], change([CODE], [["0001", CODE]])),
    ).toEqual([{ path: PATH, code: CODE, by: "code_cites_record" }]);
  });

  it("names a changed record only when it names a changed code path", () => {
    const named = record(text("`proposed`", `The wait is in \`${CODE}\`.`));
    expect(decisionsLeftProposed([named], change([PATH, CODE]))).toEqual([
      { path: PATH, code: CODE, by: "record_names_code" },
    ]);
    // The record is not part of this change.
    expect(decisionsLeftProposed([named], change([CODE]))).toEqual([]);
    // The record names nothing that changed.
    expect(decisionsLeftProposed([record(text("`proposed`"))], change([PATH, CODE]))).toEqual([]);
  });

  it.each(["`accepted`", "`proposed` (step 2 is not built)", "`superseded`"])(
    "says nothing about a record with status %s",
    (status) => {
      expect(
        decisionsLeftProposed([record(text(status))], change([PATH, CODE], [["0001", CODE]])),
      ).toEqual([]);
    },
  );

  it("reads a cited number in four digits", () => {
    expect(citedDecisionNumbers("// ADR-0001 and ADR-930, not XADR-0002")).toEqual([
      "0001",
      "0930",
    ]);
  });

  it("shows three records and counts the rest", () => {
    const left = ["a", "b", "c", "d", "e"].map((name) => ({
      path: `docs/decisions/${name}.md`,
      code: CODE,
      by: "code_cites_record" as const,
    }));
    const words = decisionsLeftProposedText(left)!;
    expect(words).toContain("[decision_left_proposed]");
    expect(words).toContain("docs/decisions/c.md");
    expect(words).not.toContain("docs/decisions/d.md");
    expect(words).toContain("and 2 more");
    expect(decisionsLeftProposedText([])).toBeNull();
  });

  it("names records by path, and no document that is not a decision record", () => {
    const cited: [string, string][] = [
      ["0001", CODE],
      ["0002", CODE],
    ];
    const left = decisionsLeftProposed(
      [
        record(text("`proposed`"), "docs/decisions/0002-b.md", "0002"),
        record(text("`proposed`")),
        record(text("`proposed`", CODE), "docs/plan.md", null),
      ],
      change(["docs/plan.md", CODE], cited),
    );
    expect(left.map(({ path }) => path)).toEqual([PATH, "docs/decisions/0002-b.md"]);
  });
});
